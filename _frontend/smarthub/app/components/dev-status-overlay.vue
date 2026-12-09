<script setup lang="ts">
import { computed, nextTick, ref, onMounted, onUnmounted } from 'vue'
import { useRoute } from 'vue-router'
import { useState } from '#app'
import { useDevStatus } from '../composables/use-dev-status'
import { useDeviceOsd } from '../composables/use-device-osd'
import {
  useSmarthubApi,
  type DevLogEntry,
  type DevLogLevel,
  type DevLogsResponse,
} from '../composables/use-smarthub-api'

const MAX_VISIBLE_LINES = 70
const FALLBACK_POLL_MS = 4000
const SSE_RECONNECT_MS = 12000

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
})

onUnmounted(() => {
  if (clockTimer) clearInterval(clockTimer)
  teardownLogStream()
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
    <!-- TOP-LEFT: KNX ROUTER HUD -->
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

.dev-hud-card--left {
  top: 14px;
  left: 14px;
  border-left: 3px solid #00ff66;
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
