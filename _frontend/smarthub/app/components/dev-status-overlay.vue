<script setup lang="ts">
import { computed, nextTick, ref, watch, onMounted, onUnmounted } from 'vue'
import { useRoute } from 'vue-router'
import { useState } from '#app'
import { useDevStatus } from '../composables/use-dev-status'
import { useDeviceOsd } from '../composables/use-device-osd'
import {
  useSmarthubApi,
  type DevLogEntry,
  type DevLogLevel,
  type DevLogsResponse,
  type TofStateDTO,
} from '../composables/use-smarthub-api'

const MAX_VISIBLE_LINES = 70
const FALLBACK_POLL_MS = 4000
const SSE_RECONNECT_MS = 12000
const TOF_STALE_MS = 2000
const TOF_MAX_CM = 400
const TOF_SSE_RECONNECT_MS = 3000
const TOF_PENDING_TIMEOUT_MS = 5000

const route = useRoute()
const api = useSmarthubApi()
const {
  devStatus,
  loading,
  error,
  latencyMs,
  isLeftCollapsed,
  isRightCollapsed,
  refresh,
  toggleLeftCollapse,
  toggleRightCollapse,
} = useDevStatus()

const { state: osdState } = useDeviceOsd()
const sseConnected = computed(() => osdState.value.sseConnected)

const isSettingsRoute = computed(() => route.path === '/settings')

const now = ref(Date.now())
let clockTimer: ReturnType<typeof setInterval> | null = null

// Live terminal state
const isTerminalCollapsed = useState<boolean>('smarthub-dev-terminal-collapsed', () => false)
const visibleLogs = ref<DevLogEntry[]>([])
const isPaused = ref(false)
const pausedQueuedCount = ref(0)
const logStreamMode = ref<'live' | 'polling' | 'disconnected'>('disconnected')
const terminalBodyRef = ref<HTMLElement | null>(null)
const stickToBottom = ref(true)

let latestLogId = 0
let pausedQueue: DevLogEntry[] = []
let logEventSource: EventSource | null = null
let fallbackPollTimer: ReturnType<typeof setInterval> | null = null
let sseReconnectTimer: ReturnType<typeof setTimeout> | null = null
let isPollingInFlight = false
let isDestroyed = false

// ToF & Display state
const isTofCollapsed = useState<boolean>('smarthub-dev-tof-collapsed', () => false)
const tofState = ref<TofStateDTO | null>(null)
const tofStreamConnected = ref(false)
const tofLastFreshLocalMs = ref<number | null>(null)
const tofPendingTarget = ref<boolean | null>(null)
const tofPendingAuto = ref(false)
const tofToggleError = ref<string | null>(null)

let tofLastSeenUpdatedAt: string | null = null
let tofEventSource: EventSource | null = null
let tofReconnectTimer: ReturnType<typeof setTimeout> | null = null
let tofPendingTimer: ReturnType<typeof setTimeout> | null = null

function clearTofPending() {
  tofPendingTarget.value = null
  tofPendingAuto.value = false
  if (tofPendingTimer) {
    clearTimeout(tofPendingTimer)
    tofPendingTimer = null
  }
}

function applyTofSnapshot(snapshot: TofStateDTO | null | undefined) {
  if (!snapshot) return
  tofState.value = snapshot

  if (snapshot.updatedAt && snapshot.updatedAt !== tofLastSeenUpdatedAt) {
    tofLastSeenUpdatedAt = snapshot.updatedAt
    if (snapshot.connected) {
      tofLastFreshLocalMs.value = Date.now()
    }
  } else if (snapshot.updatedAt && tofLastFreshLocalMs.value === null && snapshot.connected) {
    tofLastSeenUpdatedAt = snapshot.updatedAt
    tofLastFreshLocalMs.value = Date.now()
  }

  if (
    tofPendingTarget.value !== null &&
    snapshot.displayOn === tofPendingTarget.value &&
    snapshot.connected
  ) {
    clearTofPending()
    tofToggleError.value = null
  }

  if (
    tofPendingAuto.value &&
    snapshot.mode === 'auto' &&
    snapshot.connected
  ) {
    clearTofPending()
    tofToggleError.value = null
  }
}

function closeTofEventSource() {
  if (tofEventSource) {
    tofEventSource.close()
    tofEventSource = null
  }
  tofStreamConnected.value = false
}

function clearTofReconnectTimer() {
  if (tofReconnectTimer) {
    clearTimeout(tofReconnectTimer)
    tofReconnectTimer = null
  }
}

function scheduleTofReconnect() {
  if (isDestroyed || tofReconnectTimer) return
  if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return
  tofReconnectTimer = setTimeout(() => {
    tofReconnectTimer = null
    if (!isDestroyed && (typeof document === 'undefined' || document.visibilityState === 'visible')) {
      connectTofStream()
    }
  }, TOF_SSE_RECONNECT_MS)
}

function connectTofStream() {
  if (!import.meta.client || isDestroyed) return
  if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return
  if (typeof EventSource === 'undefined' || tofEventSource) return

  clearTofReconnectTimer()

  try {
    const url = api.getDevTofStreamUrl()
    const es = new EventSource(url, { withCredentials: true })
    tofEventSource = es

    es.onopen = () => {
      if (isDestroyed || tofEventSource !== es) return
      tofStreamConnected.value = true
    }

    es.addEventListener('tof-state', (evt: MessageEvent) => {
      if (isDestroyed) return
      try {
        const snapshot = JSON.parse(evt.data) as TofStateDTO
        applyTofSnapshot(snapshot)
      } catch {
        // Ignore malformed SSE payload
      }
    })

    es.onerror = () => {
      if (isDestroyed) return
      closeTofEventSource()
      scheduleTofReconnect()
    }
  } catch {
    tofStreamConnected.value = false
    scheduleTofReconnect()
  }
}

function teardownTofStream() {
  closeTofEventSource()
  clearTofReconnectTimer()
  clearTofPending()
}

function handleTofVisibilityChange() {
  if (!import.meta.client || isDestroyed) return
  if (document.visibilityState === 'visible') {
    connectTofStream()
  } else {
    closeTofEventSource()
    clearTofReconnectTimer()
  }
}

function toggleTofCollapse() {
  isTofCollapsed.value = !isTofCollapsed.value
}

const isTofLive = computed(() => {
  if (tofLastFreshLocalMs.value === null) return false
  return now.value - tofLastFreshLocalMs.value <= TOF_STALE_MS
})

const tofDistanceText = computed(() => {
  if (!isTofLive.value) return 'OFFLINE'
  const d = tofState.value?.distanceCm
  if (d === null || d === undefined) return 'OUT OF RANGE'
  return `${d.toFixed(1)} cm`
})

const tofBarPercent = computed(() => {
  if (!isTofLive.value) return 0
  const d = tofState.value?.distanceCm
  if (typeof d !== 'number' || !Number.isFinite(d)) return 0
  return Math.max(0, Math.min(100, (d / TOF_MAX_CM) * 100))
})

const tofActiveDistanceCm = computed(() => {
  const val = tofState.value?.config?.activeDistanceCm
  return typeof val === 'number' && Number.isFinite(val) ? val : 200
})

const tofPreWakeDistanceCm = computed(() => {
  const val = tofState.value?.config?.preWakeDistanceCm
  return typeof val === 'number' && Number.isFinite(val) ? val : 350
})

const tofActiveTickPercent = computed(() => {
  return Math.max(0, Math.min(100, (tofActiveDistanceCm.value / TOF_MAX_CM) * 100))
})

const tofPreWakeTickPercent = computed(() => {
  return Math.max(0, Math.min(100, (tofPreWakeDistanceCm.value / TOF_MAX_CM) * 100))
})

const isTofManualMode = computed(() => {
  if (!isTofLive.value) return false
  return tofState.value?.mode === 'manual' || tofState.value?.state === 'MANUAL'
})

const tofStatusDotClass = computed(() => {
  if (!isTofLive.value) return 'status-dot--error'
  const st = tofState.value?.state
  if (st === 'ACTIVE' || st === 'ROUTINE') return 'status-dot--ok'
  if (st === 'PRE_WAKE' || st === 'GRACE' || st === 'COOLDOWN' || st === 'MANUAL') return 'status-dot--mock'
  if (st === 'SLEEPING') return 'status-dot--muted'
  if (tofState.value?.distanceCm === null) return 'status-dot--mock'
  return 'status-dot--ok'
})

const tofBadgeLabel = computed(() => {
  if (!isTofLive.value) return 'OFFLINE'
  const st = tofState.value?.state
  const rem = tofState.value?.graceRemainingS
  if (st === 'GRACE') {
    return typeof rem === 'number' && Number.isFinite(rem) ? `GRACE ${Math.max(0, Math.ceil(rem))}s` : 'GRACE'
  }
  if (st === 'COOLDOWN') {
    return typeof rem === 'number' && Number.isFinite(rem) && rem > 0
      ? `COOLDOWN ${Math.ceil(rem)}s`
      : 'COOLDOWN'
  }
  if (st === 'ACTIVE' || st === 'PRE_WAKE' || st === 'ROUTINE' || st === 'SLEEPING' || st === 'MANUAL') {
    return st
  }
  if (tofState.value?.distanceCm === null) return 'NO TARGET'
  return 'LIVE'
})

const tofBadgeClass = computed(() => {
  if (!isTofLive.value) return 'badge--error'
  const st = tofState.value?.state
  if (st === 'ACTIVE') return 'badge--ok'
  if (st === 'PRE_WAKE' || st === 'ROUTINE') return 'badge--cyan'
  if (st === 'GRACE' || st === 'COOLDOWN') return 'badge--mock'
  if (st === 'MANUAL') return 'badge--purple'
  if (st === 'SLEEPING') return 'badge--muted'
  if (tofState.value?.distanceCm === null) return 'badge--mock'
  return 'badge--ok'
})

const tofDisplayOn = computed<boolean | null>(() => {
  return tofState.value?.displayOn ?? null
})

const tofBrightnessText = computed(() => {
  const cur = tofState.value?.currentBrightness
  const tgt = tofState.value?.targetBrightness
  const modeTag = tofState.value?.ambient?.mode === 'manual' ? 'MANUAL' : 'AUTO'
  const hasCur = typeof cur === 'number' && Number.isFinite(cur)
  const hasTgt = typeof tgt === 'number' && Number.isFinite(tgt)

  if (hasCur && hasTgt) {
    if (cur !== tgt) return `${cur}% -> ${tgt}% (${modeTag})`
    return `${cur}% (${modeTag})`
  }
  if (hasCur) return `${cur}% (${modeTag})`
  if (hasTgt) return `-- -> ${tgt}% (${modeTag})`
  return '--'
})

const tofAmbientText = computed(() => {
  const amb = tofState.value?.ambient
  if (!amb) return '--'
  return `SUN ${amb.daylightScore.toFixed(2)} · LIT ${amb.artificialScore.toFixed(2)}`
})

const tofAmbientTitle = computed(() => {
  const amb = tofState.value?.ambient
  if (!amb) return 'Ambient brightness breakdown'
  return `Score ${amb.score.toFixed(2)} | Eff. Lux ${Math.round(amb.effectiveLux)} | Source: ${amb.knxSource.toUpperCase()}`
})

const isTofBusy = computed(() => tofPendingTarget.value !== null || tofPendingAuto.value)

const tofDisplayButtonLabel = computed(() => {
  if (tofPendingTarget.value !== null) {
    return tofPendingTarget.value ? 'DISPLAY: TURNING ON…' : 'DISPLAY: TURNING OFF…'
  }
  if (tofDisplayOn.value === true) return 'DISPLAY: ON'
  if (tofDisplayOn.value === false) return 'DISPLAY: OFF'
  return 'DISPLAY: --'
})

async function handleToggleDisplay() {
  if (!isTofLive.value || isTofBusy.value) return
  const targetOn = tofDisplayOn.value === null ? true : !tofDisplayOn.value
  tofToggleError.value = null
  tofPendingTarget.value = targetOn

  if (tofPendingTimer) clearTimeout(tofPendingTimer)
  tofPendingTimer = setTimeout(() => {
    if (tofPendingTarget.value !== null) {
      tofPendingTarget.value = null
      tofToggleError.value = 'No Pi confirmation yet'
    }
  }, TOF_PENDING_TIMEOUT_MS)

  try {
    await api.setDevDisplayState({ on: targetOn })
  } catch (err: any) {
    clearTofPending()
    tofToggleError.value = err?.message || 'Display command failed'
  }
}

async function handleResumeAuto() {
  if (!isTofLive.value || isTofBusy.value) return
  tofToggleError.value = null
  tofPendingAuto.value = true

  if (tofPendingTimer) clearTimeout(tofPendingTimer)
  tofPendingTimer = setTimeout(() => {
    if (tofPendingAuto.value) {
      tofPendingAuto.value = false
      tofToggleError.value = 'No Pi confirmation yet'
    }
  }, TOF_PENDING_TIMEOUT_MS)

  try {
    await api.setDevDisplayState({ mode: 'auto' })
  } catch (err: any) {
    clearTofPending()
    tofToggleError.value = err?.message || 'Auto resume failed'
  }
}

watch(
  () => devStatus.value?.tof,
  (snapshot) => {
    if (snapshot && !tofState.value) {
      applyTofSnapshot(snapshot)
    }
  },
  { immediate: true }
)

function formatLogTime(isoString: string): string {
  const date = new Date(isoString)
  if (Number.isNaN(date.getTime())) return '--:--:--'
  const hh = String(date.getHours()).padStart(2, '0')
  const mm = String(date.getMinutes()).padStart(2, '0')
  const ss = String(date.getSeconds()).padStart(2, '0')
  return `${hh}:${mm}:${ss}`
}

function formatLevelTag(level: DevLogLevel): string {
  if (level === 'error') return 'ERR'
  if (level === 'warn') return 'WRN'
  return 'INF'
}

function scrollTerminalToBottom(force = false) {
  if (isTerminalCollapsed.value) return
  if (!force && !stickToBottom.value) return
  nextTick(() => {
    const el = terminalBodyRef.value
    if (!el) return
    el.scrollTop = el.scrollHeight
  })
}

function handleTerminalScroll() {
  const el = terminalBodyRef.value
  if (!el) return
  const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight
  stickToBottom.value = distanceFromBottom <= 24
}

function appendLogEntries(incoming: DevLogEntry[], forceScroll = false) {
  if (!Array.isArray(incoming) || incoming.length === 0) return

  const fresh: DevLogEntry[] = []
  for (const entry of incoming) {
    if (!entry || typeof entry.id !== 'number') continue
    if (entry.id <= latestLogId) continue
    latestLogId = entry.id
    fresh.push(entry)
  }

  if (fresh.length === 0) return

  if (isPaused.value) {
    pausedQueue.push(...fresh)
    if (pausedQueue.length > MAX_VISIBLE_LINES) {
      pausedQueue = pausedQueue.slice(-MAX_VISIBLE_LINES)
    }
    pausedQueuedCount.value = pausedQueue.length
    return
  }

  const merged = visibleLogs.value.concat(fresh)
  visibleLogs.value =
    merged.length > MAX_VISIBLE_LINES ? merged.slice(-MAX_VISIBLE_LINES) : merged
  scrollTerminalToBottom(forceScroll)
}

function togglePause() {
  isPaused.value = !isPaused.value
  if (!isPaused.value && pausedQueue.length > 0) {
    const merged = visibleLogs.value.concat(pausedQueue)
    visibleLogs.value =
      merged.length > MAX_VISIBLE_LINES ? merged.slice(-MAX_VISIBLE_LINES) : merged
    pausedQueue = []
    pausedQueuedCount.value = 0
    stickToBottom.value = true
    scrollTerminalToBottom(true)
  }
}

function clearLogs() {
  visibleLogs.value = []
  pausedQueue = []
  pausedQueuedCount.value = 0
}

function toggleTerminalCollapse() {
  isTerminalCollapsed.value = !isTerminalCollapsed.value
  if (!isTerminalCollapsed.value) {
    stickToBottom.value = true
    scrollTerminalToBottom(true)
  }
}

function stopFallbackPolling() {
  if (fallbackPollTimer) {
    clearInterval(fallbackPollTimer)
    fallbackPollTimer = null
  }
}

async function pollLogsOnce() {
  if (isDestroyed || isPollingInFlight) return
  if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return
  isPollingInFlight = true
  try {
    const res = await api.fetchDevLogs({
      since: latestLogId > 0 ? latestLogId : undefined,
      limit: MAX_VISIBLE_LINES,
    })
    if (isDestroyed) return
    if (typeof res.latestId === 'number' && res.latestId > latestLogId && res.entries.length === 0) {
      latestLogId = res.latestId
    }
    appendLogEntries(res.entries)
    if (logStreamMode.value !== 'live') {
      logStreamMode.value = 'polling'
    }
  } catch {
    if (logStreamMode.value !== 'live') {
      logStreamMode.value = 'disconnected'
    }
  } finally {
    isPollingInFlight = false
  }
}

function startFallbackPolling() {
  if (isDestroyed || fallbackPollTimer) return
  pollLogsOnce()
  fallbackPollTimer = setInterval(() => {
    pollLogsOnce()
  }, FALLBACK_POLL_MS)
}

function closeLogEventSource() {
  if (logEventSource) {
    logEventSource.close()
    logEventSource = null
  }
}

function scheduleSseReconnect() {
  if (isDestroyed || sseReconnectTimer) return
  sseReconnectTimer = setTimeout(() => {
    sseReconnectTimer = null
    if (!isDestroyed) {
      connectLogStream()
    }
  }, SSE_RECONNECT_MS)
}

function connectLogStream() {
  if (!import.meta.client || isDestroyed) return
  if (typeof EventSource === 'undefined') {
    startFallbackPolling()
    return
  }
  if (logEventSource) return

  try {
    const url = api.getDevLogsStreamUrl({
      since: latestLogId > 0 ? latestLogId : undefined,
      limit: MAX_VISIBLE_LINES,
    })
    const es = new EventSource(url, { withCredentials: true })
    logEventSource = es

    es.onopen = () => {
      if (isDestroyed || logEventSource !== es) return
      logStreamMode.value = 'live'
      stopFallbackPolling()
    }

    es.addEventListener('log-backlog', (evt: MessageEvent) => {
      if (isDestroyed) return
      try {
        const payload = JSON.parse(evt.data) as DevLogsResponse
        if (payload && Array.isArray(payload.entries)) {
          appendLogEntries(payload.entries, true)
          if (typeof payload.latestId === 'number' && payload.latestId > latestLogId) {
            latestLogId = payload.latestId
          }
        }
      } catch {
        // Ignore malformed SSE payload
      }
    })

    es.addEventListener('log-entry', (evt: MessageEvent) => {
      if (isDestroyed) return
      try {
        const entry = JSON.parse(evt.data) as DevLogEntry
        if (entry && typeof entry.id === 'number') {
          appendLogEntries([entry])
        }
      } catch {
        // Ignore malformed SSE payload
      }
    })

    es.onerror = () => {
      if (isDestroyed) return
      closeLogEventSource()
      logStreamMode.value = 'polling'
      startFallbackPolling()
      scheduleSseReconnect()
    }
  } catch {
    logStreamMode.value = 'polling'
    startFallbackPolling()
    scheduleSseReconnect()
  }
}

function teardownLogStream() {
  isDestroyed = true
  closeLogEventSource()
  stopFallbackPolling()
  if (sseReconnectTimer) {
    clearTimeout(sseReconnectTimer)
    sseReconnectTimer = null
  }
}

const latestLogPreview = computed(() => {
  const last = visibleLogs.value[visibleLogs.value.length - 1]
  if (!last) return 'waiting for logs…'
  return last.message.length > 42 ? `${last.message.slice(0, 42)}…` : last.message
})

const terminalStatusDotClass = computed(() => {
  if (isPaused.value) return 'status-dot--mock'
  if (logStreamMode.value === 'live') return 'status-dot--ok'
  if (logStreamMode.value === 'polling') return 'status-dot--mock'
  return 'status-dot--error'
})

const terminalBadgeLabel = computed(() => {
  if (isPaused.value) {
    return pausedQueuedCount.value > 0 ? `PAUSED +${pausedQueuedCount.value}` : 'PAUSED'
  }
  if (logStreamMode.value === 'live') return 'LIVE'
  if (logStreamMode.value === 'polling') return 'POLL'
  return 'OFF'
})

const terminalBadgeClass = computed(() => {
  if (isPaused.value) return 'badge--mock'
  if (logStreamMode.value === 'live') return 'badge--ok'
  if (logStreamMode.value === 'polling') return 'badge--mock'
  return 'badge--error'
})

onMounted(() => {
  isDestroyed = false
  clockTimer = setInterval(() => {
    now.value = Date.now()
  }, 1000)
  connectLogStream()
  connectTofStream()
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', handleTofVisibilityChange)
  }
})

onUnmounted(() => {
  if (clockTimer) clearInterval(clockTimer)
  if (typeof document !== 'undefined') {
    document.removeEventListener('visibilitychange', handleTofVisibilityChange)
  }
  teardownLogStream()
  teardownTofStream()
})

function formatTimeAgo(isoString: string | null | undefined): string {
  if (!isoString) return 'never'
  const diffSec = Math.max(0, Math.floor((now.value - new Date(isoString).getTime()) / 1000))
  if (diffSec < 60) return `${diffSec}s ago`
  const diffMin = Math.floor(diffSec / 60)
  if (diffMin < 60) return `${diffMin}m ago`
  return `${Math.floor(diffMin / 60)}h ago`
}

const knx = computed(() => devStatus.value?.knx)
const apis = computed(() => devStatus.value?.apis)

const knxStatusType = computed<'ok' | 'error' | 'mock'>(() => {
  if (!knx.value) return 'mock'
  if (!knx.value.enabled) return 'mock'
  return knx.value.connected ? 'ok' : 'error'
})

const knxStatusLabel = computed(() => {
  if (!knx.value) return 'DISCONNECTED'
  if (!knx.value.enabled) return 'MOCK'
  return knx.value.connected ? 'ONLINE' : 'DISCONNECTED'
})

const healthyApiCount = computed(() => {
  if (!apis.value) return 0
  let count = 0
  if (apis.value.backend.status === 'ok') count++
  if (apis.value.csaTransit.ready) count++
  if (apis.value.weather.status === 'ok') count++
  if (apis.value.googlePlaces.status === 'ok') count++
  if (apis.value.googleAuth.connected) count++
  if (apis.value.carRouting?.status === 'ok' || apis.value.carRouting?.status === 'degraded') count++
  return count
})
</script>

<template>
  <div class="dev-overlay-container">
    <!-- TOP-LEFT VERTICAL STACK: KNX ROUTER + TOF & DISPLAY -->
    <div class="dev-hud-left-stack">
      <!-- KNX ROUTER HUD -->
      <div
        class="dev-hud-card dev-hud-card--left"
        :class="{ 'dev-hud-card--collapsed': isLeftCollapsed }"
      >
        <div class="dev-hud-header" @click="toggleLeftCollapse">
          <div class="dev-hud-header__title">
            <span class="status-dot" :class="`status-dot--${knxStatusType}`"></span>
            KNX ROUTER
          </div>
          <button class="dev-hud-toggle-btn" :title="isLeftCollapsed ? 'Expand' : 'Collapse'">
            {{ isLeftCollapsed ? '+' : '–' }}
          </button>
        </div>

        <!-- Collapsed pill contents -->
        <div v-if="isLeftCollapsed" class="dev-hud-pill-body" @click="toggleLeftCollapse">
          <span class="badge" :class="`badge--${knxStatusType}`">{{ knxStatusLabel }}</span>
          <span class="hud-meta">{{ knx?.physAddr || '1.2.6' }}</span>
        </div>

        <!-- Expanded details -->
        <div v-else class="dev-hud-body">
          <div class="dev-hud-row">
            <span class="hud-label">STATE:</span>
            <span class="badge" :class="`badge--${knxStatusType}`">{{ knxStatusLabel }}</span>
          </div>
          <div class="dev-hud-row">
            <span class="hud-label">TARGET:</span>
            <span class="hud-value">{{ knx?.multicastIp || '224.0.23.12' }}:{{ knx?.port || 3671 }}</span>
          </div>
          <div class="dev-hud-row">
            <span class="hud-label">PHYS ADDR:</span>
            <span class="hud-value">{{ knx?.physAddr || '1.2.6' }}</span>
          </div>
          <div class="dev-hud-row">
            <span class="hud-label">SSE STREAM:</span>
            <span class="badge" :class="sseConnected ? 'badge--cyan' : 'badge--error'">
              {{ sseConnected ? 'ACTIVE' : 'RECONNECTING' }}
            </span>
          </div>
          <div class="dev-hud-row">
            <span class="hud-label">TELEGRAM:</span>
            <span class="hud-value hud-value--accent">{{ formatTimeAgo(knx?.lastTelegram) }}</span>
          </div>
        </div>
      </div>

      <!-- TOF & DISPLAY HUD (no backdrop-filter or heavy animations for Pi 2B perf) -->
      <div
        class="dev-hud-card dev-hud-card--tof"
        :class="{ 'dev-hud-card--collapsed': isTofCollapsed }"
      >
        <div class="dev-hud-header" @click="toggleTofCollapse">
          <div class="dev-hud-header__title">
            <span class="status-dot" :class="tofStatusDotClass"></span>
            TOF &amp; DISPLAY
            <span class="badge" :class="tofBadgeClass">{{ tofBadgeLabel }}</span>
          </div>
          <button class="dev-hud-toggle-btn" :title="isTofCollapsed ? 'Expand' : 'Collapse'">
            {{ isTofCollapsed ? '+' : '–' }}
          </button>
        </div>

        <!-- Collapsed pill -->
        <div v-if="isTofCollapsed" class="dev-hud-pill-body" @click="toggleTofCollapse">
          <span class="tof-pill-distance">{{ tofDistanceText }}</span>
          <span
            class="badge"
            :class="tofDisplayOn === true ? 'badge--ok' : (tofDisplayOn === false ? 'badge--error' : 'badge--mock')"
          >
            {{ tofDisplayOn === true ? 'DISP ON' : (tofDisplayOn === false ? 'DISP OFF' : 'DISP --') }}
          </span>
        </div>

        <!-- Expanded body -->
        <div v-else class="dev-hud-body">
          <div class="tof-readout-row">
            <span class="hud-label">DISTANCE:</span>
            <span
              class="tof-distance-value"
              :class="{
                'tof-distance-value--offline': !isTofLive,
                'tof-distance-value--oor': isTofLive && tofState?.distanceCm === null,
              }"
            >
              {{ tofDistanceText }}
            </span>
          </div>

          <div class="tof-bar-wrap">
            <div class="tof-bar-track">
              <div
                class="tof-bar-fill"
                :class="{ 'tof-bar-fill--offline': !isTofLive }"
                :style="{ width: `${tofBarPercent}%` }"
              ></div>
              <div
                class="tof-bar-tick tof-bar-tick--active"
                :style="{ left: `${tofActiveTickPercent}%` }"
                :title="`Active zone: ${tofActiveDistanceCm} cm`"
              ></div>
              <div
                class="tof-bar-tick tof-bar-tick--prewake"
                :style="{ left: `${tofPreWakeTickPercent}%` }"
                :title="`Pre-wake zone: ${tofPreWakeDistanceCm} cm`"
              ></div>
            </div>
            <div class="tof-bar-scale">
              <span>0</span>
              <span class="tof-scale-zones">{{ tofActiveDistanceCm }} / {{ tofPreWakeDistanceCm }}</span>
              <span>400 cm</span>
            </div>
          </div>

          <div class="dev-hud-row">
            <span class="hud-label">BRIGHTNESS:</span>
            <span class="hud-value hud-value--accent">{{ tofBrightnessText }}</span>
          </div>

          <div class="dev-hud-row" :title="tofAmbientTitle">
            <span class="hud-label">AMBIENT:</span>
            <span class="hud-value">{{ tofAmbientText }}</span>
          </div>

          <div class="dev-hud-row">
            <span class="hud-label">STREAM:</span>
            <span class="badge" :class="tofStreamConnected ? 'badge--cyan' : 'badge--error'">
              {{ tofStreamConnected ? 'SSE' : 'RECONNECT' }}
            </span>
          </div>

          <div class="dev-hud-row">
            <span class="hud-label">SAMPLE:</span>
            <span class="hud-value hud-value--accent">{{ formatTimeAgo(tofState?.updatedAt) }}</span>
          </div>

          <div class="tof-actions-row">
            <button
              type="button"
              class="tof-display-btn"
              :class="{
                'tof-display-btn--on': isTofLive && tofDisplayOn === true && !isTofBusy,
                'tof-display-btn--off': isTofLive && tofDisplayOn === false && !isTofBusy,
                'tof-display-btn--pending': tofPendingTarget !== null,
              }"
              :disabled="!isTofLive || isTofBusy"
              :title="!isTofLive ? 'Pi ToF agent offline' : 'Toggle 12V MOSFET display power (enters MANUAL hold)'"
              @click="handleToggleDisplay"
            >
              {{ tofDisplayButtonLabel }}
            </button>

            <button
              v-if="isTofManualMode"
              type="button"
              class="tof-auto-btn"
              :class="{ 'tof-auto-btn--pending': tofPendingAuto }"
              :disabled="!isTofLive || isTofBusy"
              title="Return to automatic presence control"
              @click="handleResumeAuto"
            >
              {{ tofPendingAuto ? 'AUTO…' : 'AUTO' }}
            </button>
          </div>

          <div v-if="!isTofLive" class="tof-stale-note">
            No sample in &gt;2s — manual toggle disabled until Pi reconnects.
          </div>
          <div v-else-if="tofToggleError" class="dev-hud-error">
            {{ tofToggleError }}
          </div>
        </div>
      </div>
    </div>

    <!-- TOP-RIGHT: API HEALTH HUD -->
    <div
      class="dev-hud-card dev-hud-card--right"
      :class="{
        'dev-hud-card--collapsed': isRightCollapsed,
        'dev-hud-card--settings-offset': isSettingsRoute,
      }"
    >
      <div class="dev-hud-header" @click="toggleRightCollapse">
        <div class="dev-hud-header__title">
          <span class="status-dot" :class="healthyApiCount >= 4 ? 'status-dot--ok' : 'status-dot--mock'"></span>
          API STATUS
        </div>
        <div class="dev-hud-header__actions">
          <button class="dev-hud-refresh-btn" @click.stop="refresh" :disabled="loading" title="Refresh diagnostics">
            <i class="fa-solid fa-arrows-rotate" :class="{ 'fa-spin': loading }"></i>
          </button>
          <button class="dev-hud-toggle-btn" :title="isRightCollapsed ? 'Expand' : 'Collapse'">
            {{ isRightCollapsed ? '+' : '–' }}
          </button>
        </div>
      </div>

      <!-- Collapsed pill contents -->
      <div v-if="isRightCollapsed" class="dev-hud-pill-body" @click="toggleRightCollapse">
        <span class="badge" :class="healthyApiCount >= 5 ? 'badge--ok' : 'badge--mock'">
          {{ healthyApiCount }}/6 OK
        </span>
        <span class="hud-meta">{{ latencyMs }}ms</span>
      </div>

      <!-- Expanded details -->
      <div v-else class="dev-hud-body">
        <!-- Backend -->
        <div class="dev-hud-row">
          <span class="hud-label">BACKEND:</span>
          <span class="hud-value">{{ latencyMs }}ms</span>
          <span class="badge badge--ok">200 OK</span>
        </div>

        <!-- CSA Transit -->
        <div class="dev-hud-row">
          <span class="hud-label">CSA GTFS:</span>
          <span class="hud-value">{{ apis?.csaTransit.backend || 'in-memory' }}</span>
          <span class="badge" :class="apis?.csaTransit.ready ? 'badge--ok' : 'badge--mock'">
            {{ apis?.csaTransit.ready ? 'READY' : 'LOADING' }}
          </span>
        </div>

        <!-- Car Routing -->
        <div class="dev-hud-row">
          <span class="hud-label">CAR ROUTE:</span>
          <span class="hud-value">{{ apis?.carRouting?.provider || 'OSRM' }}</span>
          <span class="badge" :class="apis?.carRouting?.status === 'ok' ? 'badge--ok' : (apis?.carRouting?.status === 'degraded' ? 'badge--mock' : 'badge--error')">
            {{ apis?.carRouting?.status === 'ok' ? 'LIVE' : (apis?.carRouting?.status === 'degraded' ? 'FALLBACK' : 'ERR') }}
          </span>
        </div>

        <!-- Weather -->
        <div class="dev-hud-row">
          <span class="hud-label">WEATHER:</span>
          <span class="hud-value">Open-Meteo</span>
          <span class="badge" :class="apis?.weather.status === 'ok' ? 'badge--ok' : 'badge--error'">
            {{ apis?.weather.status === 'ok' ? 'CACHED' : 'ERR' }}
          </span>
        </div>

        <!-- Places / Geocoding -->
        <div class="dev-hud-row">
          <span class="hud-label">GEOCODE:</span>
          <span class="hud-value">Google Maps</span>
          <span class="badge" :class="apis?.googlePlaces.keyConfigured ? 'badge--ok' : 'badge--error'">
            {{ apis?.googlePlaces.keyConfigured ? 'KEY SET' : 'NO KEY' }}
          </span>
        </div>

        <!-- Google Auth -->
        <div class="dev-hud-row">
          <span class="hud-label">GOOGLE:</span>
          <span class="hud-value">{{ apis?.googleAuth.connected ? 'OAuth' : 'Unlinked' }}</span>
          <span class="badge" :class="apis?.googleAuth.connected ? 'badge--ok' : 'badge--mock'">
            {{ apis?.googleAuth.connected ? 'LINKED' : 'NONE' }}
          </span>
        </div>

        <div v-if="error" class="dev-hud-error">
          {{ error }}
        </div>
      </div>
    </div>

    <!-- BOTTOM-RIGHT: LIVE BACKEND TERMINAL -->
    <div
      class="dev-terminal-card"
      :class="{ 'dev-terminal-card--collapsed': isTerminalCollapsed }"
    >
      <div class="dev-hud-header" @click="toggleTerminalCollapse">
        <div class="dev-hud-header__title">
          <span class="status-dot" :class="terminalStatusDotClass"></span>
          LIVE TERMINAL
          <span class="badge" :class="terminalBadgeClass">{{ terminalBadgeLabel }}</span>
        </div>
        <div class="dev-hud-header__actions">
          <button
            class="dev-term-action-btn"
            :class="{ 'dev-term-action-btn--active': isPaused }"
            @click.stop="togglePause"
            :title="isPaused ? 'Resume live output' : 'Pause live output'"
          >
            {{ isPaused ? 'RESUME' : 'PAUSE' }}
          </button>
          <button
            class="dev-term-action-btn"
            @click.stop="clearLogs"
            title="Clear terminal output"
          >
            CLR
          </button>
          <button
            class="dev-hud-toggle-btn"
            :title="isTerminalCollapsed ? 'Expand terminal' : 'Collapse terminal'"
          >
            {{ isTerminalCollapsed ? '+' : '–' }}
          </button>
        </div>
      </div>

      <!-- Collapsed pill -->
      <div
        v-if="isTerminalCollapsed"
        class="dev-hud-pill-body"
        @click="toggleTerminalCollapse"
      >
        <span class="hud-meta">{{ visibleLogs.length }} lines</span>
        <span class="term-pill-preview">{{ latestLogPreview }}</span>
      </div>

      <!-- Expanded live terminal -->
      <div
        v-else
        ref="terminalBodyRef"
        class="dev-terminal-body"
        @scroll.passive="handleTerminalScroll"
      >
        <div v-if="visibleLogs.length === 0" class="term-empty">
          Waiting for backend logs…
        </div>
        <div
          v-for="entry in visibleLogs"
          :key="entry.id"
          class="term-line"
          :class="`term-line--${entry.level}`"
        >
          <span class="term-time">{{ formatLogTime(entry.timestamp) }}</span>
          <span class="term-lvl" :class="`term-lvl--${entry.level}`">{{ formatLevelTag(entry.level) }}</span>
          <span class="term-msg">{{ entry.message }}</span>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.dev-overlay-container {
  pointer-events: none;
  position: fixed;
  inset: 0;
  z-index: 9500;
  overflow: hidden;
}

.dev-hud-card {
  pointer-events: auto;
  position: fixed;
  background: rgba(8, 10, 16, 0.94);
  backdrop-filter: blur(8px);
  -webkit-backdrop-filter: blur(8px);
  border: 1px solid rgba(255, 255, 255, 0.22);
  border-radius: 8px;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.6);
  color: #ffffff;
  font-family: ui-monospace, SFMono-Regular, "Roboto Mono", Menlo, Consolas, monospace;
  font-size: 11px;
  line-height: 1.4;
  user-select: none;
  transition: right 0.25s ease, opacity 0.2s ease, transform 0.2s ease;
  min-width: 230px;
}

.dev-hud-left-stack {
  pointer-events: none;
  position: fixed;
  top: 14px;
  left: 14px;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 10px;
  max-height: calc(100vh - 144px);
}

.dev-hud-left-stack .dev-hud-card {
  position: static;
}

.dev-hud-card--left {
  border-left: 3px solid #00ff66;
}

.dev-hud-card--tof {
  background: rgba(8, 10, 16, 0.96);
  backdrop-filter: none;
  -webkit-backdrop-filter: none;
  transition: none;
  border-left: 3px solid #f59e0b;
  width: 248px;
}

.dev-hud-card--tof.dev-hud-card--collapsed {
  width: auto;
}

.tof-pill-distance {
  color: #ffffff;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}

.tof-readout-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
}

.tof-distance-value {
  color: #ffffff;
  font-size: 16px;
  font-weight: 800;
  letter-spacing: 0.02em;
  font-variant-numeric: tabular-nums;
}

.tof-distance-value--oor {
  color: #ffd600;
  font-size: 12px;
}

.tof-distance-value--offline {
  color: #ff4d79;
  font-size: 12px;
}

.tof-bar-wrap {
  display: flex;
  flex-direction: column;
  gap: 3px;
  margin: 2px 0;
}

.tof-bar-track {
  position: relative;
  width: 100%;
  height: 8px;
  background: rgba(255, 255, 255, 0.12);
  border-radius: 3px;
  overflow: hidden;
}

.tof-bar-fill {
  height: 100%;
  background: #f59e0b;
}

.tof-bar-fill--offline {
  background: #64748b;
}

.tof-bar-tick {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 2px;
  transform: translateX(-50%);
  pointer-events: none;
  z-index: 2;
}

.tof-bar-tick--active {
  background: #00ff66;
}

.tof-bar-tick--prewake {
  background: #ffd600;
}

.tof-bar-scale {
  display: flex;
  justify-content: space-between;
  color: #94a3b8;
  font-size: 9px;
  font-variant-numeric: tabular-nums;
}

.tof-scale-zones {
  color: #cbd5e1;
}

.tof-actions-row {
  margin-top: 4px;
  display: flex;
  align-items: stretch;
  gap: 6px;
}

.tof-display-btn {
  flex: 1;
  min-width: 0;
  padding: 6px 8px;
  border-radius: 4px;
  border: 1px solid rgba(255, 255, 255, 0.25);
  background: rgba(255, 255, 255, 0.08);
  color: #e2e8f0;
  font-family: inherit;
  font-size: 11px;
  font-weight: 800;
  letter-spacing: 0.05em;
  cursor: pointer;
}

.tof-auto-btn {
  flex-shrink: 0;
  padding: 6px 9px;
  border-radius: 4px;
  border: 1px solid #00e5ff;
  background: rgba(0, 229, 255, 0.16);
  color: #00e5ff;
  font-family: inherit;
  font-size: 10px;
  font-weight: 800;
  letter-spacing: 0.05em;
  cursor: pointer;
}

.tof-auto-btn--pending {
  color: #ffd600;
  border-color: #ffd600;
  background: rgba(255, 214, 0, 0.18);
  cursor: wait;
}

.tof-auto-btn:disabled:not(.tof-auto-btn--pending) {
  opacity: 0.48;
  cursor: not-allowed;
}

.tof-display-btn--on {
  color: #00ff66;
  background: rgba(0, 255, 102, 0.16);
  border-color: #00ff66;
}

.tof-display-btn--off {
  color: #ff4d79;
  background: rgba(255, 0, 85, 0.18);
  border-color: #ff0055;
}

.tof-display-btn--pending {
  color: #ffd600;
  background: rgba(255, 214, 0, 0.18);
  border-color: #ffd600;
  cursor: wait;
}

.tof-display-btn:disabled:not(.tof-display-btn--pending) {
  opacity: 0.48;
  cursor: not-allowed;
}

.tof-stale-note {
  color: #fda4af;
  font-size: 9.5px;
  line-height: 1.3;
}

.dev-hud-card--right {
  top: 14px;
  right: 14px;
  border-right: 3px solid #00e5ff;
}

/* Offset top-right HUD on settings page to prevent colliding with ProfileButton (top: 24px; right: 24px) */
.dev-hud-card--settings-offset {
  right: 84px !important;
}

.dev-hud-card--collapsed {
  min-width: auto;
}

.dev-hud-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 6px 10px;
  background: rgba(255, 255, 255, 0.05);
  border-bottom: 1px solid rgba(255, 255, 255, 0.12);
  cursor: pointer;
  letter-spacing: 0.05em;
  font-weight: 700;
}

.dev-hud-header__title {
  display: flex;
  align-items: center;
  gap: 6px;
  color: #e2e8f0;
}

.dev-hud-header__actions {
  display: flex;
  align-items: center;
  gap: 6px;
}

.dev-hud-toggle-btn,
.dev-hud-refresh-btn {
  background: transparent;
  border: none;
  color: #94a3b8;
  cursor: pointer;
  font-size: 11px;
  font-weight: bold;
  padding: 2px 4px;
  border-radius: 3px;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: color 0.15s ease, background 0.15s ease;
}

.dev-hud-toggle-btn:hover,
.dev-hud-refresh-btn:hover {
  color: #ffffff;
  background: rgba(255, 255, 255, 0.1);
}

.dev-hud-pill-body {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 10px;
  cursor: pointer;
}

.dev-hud-body {
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding: 8px 10px;
}

.dev-hud-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.hud-label {
  color: #94a3b8;
  font-weight: 600;
}

.hud-value {
  color: #ffffff;
  font-weight: 500;
  text-overflow: ellipsis;
  overflow: hidden;
  white-space: nowrap;
}

.hud-value--accent {
  color: #38bdf8;
}

.hud-meta {
  color: #94a3b8;
  font-size: 10px;
}

/* Status dots */
.status-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  display: inline-block;
}

.status-dot--ok {
  background: #00ff66;
  box-shadow: 0 0 6px #00ff66;
}

.status-dot--error {
  background: #ff0055;
  box-shadow: 0 0 6px #ff0055;
}

.status-dot--mock {
  background: #ffd600;
  box-shadow: 0 0 6px #ffd600;
}

.status-dot--muted {
  background: #94a3b8;
  box-shadow: none;
}

/* Badges */
.badge {
  display: inline-block;
  padding: 1px 5px;
  border-radius: 3px;
  font-size: 9px;
  font-weight: 800;
  letter-spacing: 0.05em;
  text-transform: uppercase;
}

.badge--ok {
  color: #00ff66;
  background: rgba(0, 255, 102, 0.16);
  border: 1px solid #00ff66;
}

.badge--error {
  color: #ff0055;
  background: rgba(255, 0, 85, 0.18);
  border: 1px solid #ff0055;
}

.badge--mock {
  color: #ffd600;
  background: rgba(255, 214, 0, 0.18);
  border: 1px solid #ffd600;
}

.badge--cyan {
  color: #00e5ff;
  background: rgba(0, 229, 255, 0.18);
  border: 1px solid #00e5ff;
}

.badge--purple {
  color: #d8b4fe;
  background: rgba(168, 85, 247, 0.22);
  border: 1px solid #a855f7;
}

.badge--muted {
  color: #cbd5e1;
  background: rgba(148, 163, 184, 0.16);
  border: 1px solid #64748b;
}

.dev-hud-error {
  margin-top: 4px;
  padding: 4px;
  background: rgba(255, 0, 85, 0.15);
  border: 1px solid #ff0055;
  border-radius: 4px;
  color: #ff85a1;
  font-size: 10px;
}

/* Bottom-right Live Terminal (no backdrop-filter or animations for Pi 2B perf) */
.dev-terminal-card {
  pointer-events: auto;
  position: fixed;
  right: 14px;
  bottom: 14px;
  width: min(560px, calc(100vw - 140px));
  background: rgba(8, 10, 16, 0.96);
  border: 1px solid rgba(255, 255, 255, 0.22);
  border-bottom: 3px solid #a855f7;
  border-radius: 8px;
  box-shadow: 0 8px 20px rgba(0, 0, 0, 0.65);
  color: #e2e8f0;
  font-family: ui-monospace, SFMono-Regular, "Roboto Mono", Menlo, Consolas, monospace;
  font-size: 11px;
  line-height: 1.38;
  user-select: none;
}

.dev-terminal-card--collapsed {
  width: auto;
  max-width: min(380px, calc(100vw - 140px));
}

.dev-term-action-btn {
  background: rgba(255, 255, 255, 0.06);
  border: 1px solid rgba(255, 255, 255, 0.16);
  color: #cbd5e1;
  cursor: pointer;
  font-family: inherit;
  font-size: 9px;
  font-weight: 700;
  letter-spacing: 0.04em;
  padding: 1px 5px;
  border-radius: 3px;
}

.dev-term-action-btn:hover {
  color: #ffffff;
  background: rgba(255, 255, 255, 0.14);
}

.dev-term-action-btn--active {
  color: #ffd600;
  border-color: #ffd600;
  background: rgba(255, 214, 0, 0.14);
}

.term-pill-preview {
  color: #cbd5e1;
  font-size: 10px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 240px;
}

.dev-terminal-body {
  height: 185px;
  overflow-y: auto;
  overflow-x: hidden;
  padding: 6px 8px;
  contain: content;
  user-select: text;
  background: rgba(4, 6, 10, 0.92);
  border-radius: 0 0 6px 6px;
}

.term-empty {
  color: #64748b;
  font-size: 10px;
  padding: 4px 2px;
}

.term-line {
  display: flex;
  align-items: baseline;
  gap: 6px;
  padding: 1px 0;
  font-size: 10.5px;
  line-height: 1.35;
  word-break: break-word;
}

.term-time {
  color: #64748b;
  flex-shrink: 0;
  font-variant-numeric: tabular-nums;
}

.term-lvl {
  flex-shrink: 0;
  font-size: 9px;
  font-weight: 800;
  letter-spacing: 0.04em;
  width: 24px;
}

.term-lvl--info {
  color: #38bdf8;
}

.term-lvl--warn {
  color: #ffd600;
}

.term-lvl--error {
  color: #ff4d79;
}

.term-msg {
  color: #e2e8f0;
  white-space: pre-wrap;
  min-width: 0;
}

.term-line--warn .term-msg {
  color: #fde68a;
}

.term-line--error .term-msg {
  color: #fda4af;
}
</style>
