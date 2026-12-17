<script setup lang="ts">
import { ref, computed, watch, onMounted, onBeforeUnmount } from 'vue'
import { useRouter, useRoute } from 'vue-router'
import { useRuntimeConfig } from '#app'
import {
  useSettings,
  DEFAULT_PRESENCE_SETTINGS,
  type PresenceSettings,
} from '../composables/use-settings.js'
import {
  derivePreWakeCm,
  STAY_AWAKE_PRESETS,
  BRIGHTNESS_COMFORT_PRESETS,
  BRIGHTNESS_COMFORT_LIST,
  ROI_CONE_PRESETS,
  ROI_CONE_LIST,
  matchStayAwakePreset,
  matchBrightnessComfortPreset,
  matchRoiPreset,
  formatWakeDistanceMeters,
  formatGraceShort,
  formatRoiSummary,
  formatAdvancedSummary as formatPresenceAdvancedSummary,
  type BrightnessComfortPresetKey,
  type RoiConePresetKey,
} from '../utils/presence-presets'
import { useSmarthubApi } from '../composables/use-smarthub-api.js'
import { useRoutineComparison } from '../composables/use-routine-comparison.js'
import {
  useDeviceOsd,
  OSD_ACTION_METADATA,
  KNOB_SLOT_METADATA,
  type OsdHardwareAction,
} from '../composables/use-device-osd'
import DatePickerPopup from '../components/date-picker-popup.vue'
import AddressAutocomplete from '../components/address-autocomplete.vue'

definePageMeta({
  alias: ['/routine-settings'],
})

const router = useRouter()
const route = useRoute()

const activeSection = ref<'general' | 'hardware'>('general')

watch(
  () => route.query.section,
  (val) => {
    activeSection.value = val === 'hardware' ? 'hardware' : 'general'
  },
  { immediate: true }
)

function setSection(section: 'general' | 'hardware') {
  if (section === 'general' && osdState.value.learningAction) {
    cancelLearningKey()
  }
  activeSection.value = section
  router.replace({
    query: {
      ...route.query,
      section: section === 'hardware' ? 'hardware' : undefined,
    },
  })
}

function handleBack() {
  if (activeSection.value === 'hardware') {
    setSection('general')
  } else {
    router.push('/dashboard')
  }
}

const { state, getGlobalSettings, addRoutineItem, updateRoutineItem, removeRoutineItem, saveGlobalSettings } = useSettings()
const { geocodePlace, get, fetchMe, logout } = useSmarthubApi()
const {
  state: osdState,
  startLearningKey,
  cancelLearningKey,
  resetKeymapToDefaults,
  moveKnobSlot,
  enterSlotByIndex,
  triggerAction: triggerOsdAction,
} = useDeviceOsd()

function toggleLearnAction(action: OsdHardwareAction) {
  if (osdState.value.learningAction === action) {
    cancelLearningKey()
  } else {
    startLearningKey(action)
  }
}

const globalSettings = computed(() => getGlobalSettings())

const speedValues = ['very-slow', 'slow', 'medium', 'fast', 'very-fast'] as const
const speedLabels = ['Very Slow', 'Slow', 'Medium', 'Fast', 'Very Fast'] as const

const displaySpeedNumber = computed({
  get() {
    const speed = globalSettings.value.displaySpeed || 'medium'
    const idx = speedValues.indexOf(speed)
    return idx !== -1 ? idx + 1 : 3
  },
  set(val: number) {
    const idx = val - 1
    if (idx >= 0 && idx < speedValues.length) {
      globalSettings.value.displaySpeed = speedValues[idx]
      saveGlobalSettings()
    }
  }
})

const currentDisplaySpeedLabel = computed(() => {
  const speed = globalSettings.value.displaySpeed || 'medium'
  const idx = speedValues.indexOf(speed)
  return idx !== -1 ? speedLabels[idx] : 'Medium'
})

const routines = computed(() => state.value.routines)

const { getComparison: getRoutineComparison } = useRoutineComparison({
  routines,
  onRoutineUpdated: (updatedRoutine) => {
    updateRoutineItem(updatedRoutine)
  }
})

const expandedRoutineId = ref<string | null>(null)
const expandedAdvancedIds = ref<Record<string, boolean>>({})

function toggleRoutineExpanded(id: string) {
  expandedRoutineId.value = expandedRoutineId.value === id ? null : id
}

function toggleAdvancedExpanded(id: string) {
  expandedAdvancedIds.value[id] = !expandedAdvancedIds.value[id]
}

function formatAdvancedSummary(item: any): string {
  const start = item.startTime || '--:--'
  const end = item.endTime || '--:--'
  const alarmCount = Array.isArray(item.alarms) ? item.alarms.length : 0
  const alarmLabel = alarmCount === 1 ? '1 alarm' : `${alarmCount} alarms`
  return `${start}–${end} · ${alarmLabel}`
}

async function addNewRoutine() {
  const created = await addRoutineItem()
  if (created?.id) {
    expandedRoutineId.value = created.id
  }
}

async function handleDeleteRoutine(id: string) {
  await removeRoutineItem(id)
  if (expandedRoutineId.value === id) {
    expandedRoutineId.value = null
  }
  delete expandedAdvancedIds.value[id]
}

function formatActiveDays(days?: number[]): string {
  if (!days || days.length === 0) return 'No days'
  if (days.length === 7) return 'Every day'
  const sorted = [...days].sort((a, b) => a - b)
  const isWeekdays = sorted.length === 5 && [1, 2, 3, 4, 5].every(d => sorted.includes(d))
  if (isWeekdays) return 'Mo - Fr'
  const isWeekend = sorted.length === 2 && [0, 6].every(d => sorted.includes(d))
  if (isWeekend) return 'Weekend'
  return sorted.map(d => daysOfWeek[d]).join(', ')
}

function addAlarm(item: any) {
  if (!item.alarms) item.alarms = []
  item.alarms.push({
    id: crypto.randomUUID(),
    time: item.startTime,
    enabled: true
  })
}

function removeAlarm(item: any, alarmId: string) {
  item.alarms = item.alarms.filter((a: any) => a.id !== alarmId)
}

function toggleDay(item: any, dayIndex: number) {
  if (!item.activeDays) item.activeDays = []
  const idx = item.activeDays.indexOf(dayIndex)
  if (idx === -1) {
    item.activeDays.push(dayIndex)
  } else {
    item.activeDays.splice(idx, 1)
  }
  updateRoutineItem(item)
}

const daysOfWeek = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa']

const googleConnected = ref(false)
const googleEmail = ref<string | null>(null)
const userEmail = ref<string | null>(null)
const statusMessage = ref('')
const loadingStatus = ref(true)

const config = useRuntimeConfig()
const apiBase = String(config.public.apiBaseUrl || '').replace(/\/$/, '')

const refreshGoogleStatus = async () => {
  loadingStatus.value = true
  try {
    const me = await fetchMe()
    userEmail.value = me.user?.email ?? null
    googleConnected.value = me.googleConnected
    googleEmail.value = me.googleEmail
  } catch {
    statusMessage.value = 'Could not load status'
  } finally {
    loadingStatus.value = false
  }
}

const connectGoogle = () => {
  statusMessage.value = ''
  window.location.href = `${apiBase}/api/auth/google/connect`
}

const handleLogout = async () => {
  await logout()
  await router.push('/login')
}

const toastMessage = ref('')
const toastType = ref<'success' | 'error'>('success')
let toastTimeout: ReturnType<typeof setTimeout> | null = null
function showToast(msg: string, type: 'success' | 'error' = 'success') {
  toastMessage.value = msg
  toastType.value = type
  if (toastTimeout) clearTimeout(toastTimeout)
  toastTimeout = setTimeout(() => { toastMessage.value = '' }, 6000)
}

async function autoConfigure(item: any) {
  if (!item.destination) { showToast('Please set a destination first.', 'error'); return; }
  if (!item.startAddress) { showToast('Please set a start address first.', 'error'); return; }

  try {
    let destCoords = item.destCoords?.address === item.destination ? item.destCoords : undefined
    if (!destCoords) {
      const place = await geocodePlace(item.destination)
      destCoords = {
        address: item.destination,
        lat: place.coordinates.lat,
        lon: place.coordinates.lon,
        formattedAddress: place.formattedAddress
      }
      item.destCoords = destCoords
    }

    let startCoords = item.startCoords?.address === item.startAddress ? item.startCoords : undefined
    if (!startCoords) {
      const home = await geocodePlace(item.startAddress)
      startCoords = {
        address: item.startAddress,
        lat: home.coordinates.lat,
        lon: home.coordinates.lon,
        formattedAddress: home.formattedAddress
      }
      item.startCoords = startCoords
    }

    const arrival = item.arrivalTime.includes(':') && item.arrivalTime.split(':').length >= 2 ? (item.arrivalTime.length === 5 ? item.arrivalTime + ':00' : item.arrivalTime) : item.arrivalTime + ':00'

    let departureTimeStr = ''
    
    if (item.transportMode === 'bus' && startCoords && destCoords) {
      const routes = await get<any[]>('/api/bus/route', {
        lat_a: startCoords.lat,
        lon_a: startCoords.lon,
        lat_b: destCoords.lat,
        lon_b: destCoords.lon,
        arrival_time: arrival,
        max_transfers: 2,
      })
      if (!routes || routes.length === 0) throw new Error('No bus routes found for this arrival time.')
      
      const firstRoute = routes[0]
      if (firstRoute && firstRoute.departure_time) {
        departureTimeStr = firstRoute.departure_time.slice(0, 5)
      } else {
        throw new Error('Could not parse departure time.')
      }
    } else if (item.transportMode === 'car' && startCoords && destCoords) {
      const carRoute = await get<any>('/api/car/route', {
        lat_a: startCoords.lat,
        lon_a: startCoords.lon,
        lat_b: destCoords.lat,
        lon_b: destCoords.lon,
        arrival_time: arrival,
      })
      if (!carRoute || !carRoute.departureTime) throw new Error('Could not calculate driving route.')
      departureTimeStr = carRoute.departureTime.slice(0, 5)
    } else {
      throw new Error('Could not resolve route coordinates.')
    }

    if (departureTimeStr) {
      const shiftTime = (timeStr: string, diffMins: number) => {
        const [h, m] = timeStr.split(':').map(Number);
        const total = h * 60 + m + diffMins;
        const wrapped = ((total % 1440) + 1440) % 1440;
        return `${String(Math.floor(wrapped / 60)).padStart(2, '0')}:${String(wrapped % 60).padStart(2, '0')}`;
      };

      const newVisibilityStart = shiftTime(departureTimeStr, -60)
      const newVisibilityEnd = shiftTime(item.arrivalTime, 30)
      const alarmTime = shiftTime(departureTimeStr, -45)

      item.startTime = newVisibilityStart
      item.endTime = newVisibilityEnd
      
      if (!item.alarms) item.alarms = []
      item.alarms = [{ id: crypto.randomUUID(), time: alarmTime, enabled: true }]
      
      updateRoutineItem(item)
      showToast(`To arrive at ${item.arrivalTime}, you depart at ${departureTimeStr}. Alarm set to ${alarmTime}.`)
    }

  } catch (e) {
    showToast(e instanceof Error ? e.message : String(e), 'error')
  }
}

function toggleDevOverlay(e: Event) {
  const target = e.target as HTMLInputElement
  globalSettings.value.devOverlayEnabled = target.checked
  saveGlobalSettings()
  showToast(target.checked ? 'Dev status overlay enabled' : 'Dev status overlay disabled')
}

let presenceSaveTimer: ReturnType<typeof setTimeout> | null = null

const isAdvancedTimingOpen = ref(false)
const isRoiOpen = ref(false)

const presenceSettings = computed<PresenceSettings>(() => {
  if (!globalSettings.value.presence) {
    globalSettings.value.presence = { ...DEFAULT_PRESENCE_SETTINGS }
  }
  return globalSettings.value.presence
})

const activeStayAwakePreset = computed(() =>
  matchStayAwakePreset(presenceSettings.value.graceSeconds)
)

const activeBrightnessComfortPreset = computed(() =>
  matchBrightnessComfortPreset(presenceSettings.value)
)

const activeRoiPreset = computed(() => matchRoiPreset(presenceSettings.value))

const advancedTimingSummary = computed(() =>
  formatPresenceAdvancedSummary(presenceSettings.value)
)

const roiSummary = computed(() => formatRoiSummary(presenceSettings.value))

function schedulePresenceSave() {
  if (presenceSaveTimer) clearTimeout(presenceSaveTimer)
  presenceSaveTimer = setTimeout(() => {
    presenceSaveTimer = null
    saveGlobalSettings()
  }, 250)
}

function togglePresenceEnabled(e: Event) {
  const checked = (e.target as HTMLInputElement).checked
  presenceSettings.value.enabled = checked
  saveGlobalSettings()
  showToast(checked ? 'Presence auto-wake enabled' : 'Presence auto-wake disabled')
}

function toggleRoutineWakeEnabled(e: Event) {
  const checked = (e.target as HTMLInputElement).checked
  presenceSettings.value.routineWakeEnabled = checked
  saveGlobalSettings()
}

function toggleWakeFadeEnabled(e: Event) {
  const checked = (e.target as HTMLInputElement).checked
  presenceSettings.value.wakeFadeEnabled = checked
  saveGlobalSettings()
}

function setAutoBrightnessMode(autoEnabled: boolean) {
  if (presenceSettings.value.autoBrightnessEnabled === autoEnabled) return
  presenceSettings.value.autoBrightnessEnabled = autoEnabled
  saveGlobalSettings()
}

function updateSimpleWakeDistance(rawValue: string) {
  const parsed = parseInt(rawValue, 10)
  if (!Number.isFinite(parsed)) return
  const p = presenceSettings.value
  p.activeDistanceCm = parsed
  p.preWakeDistanceCm = derivePreWakeCm(parsed)
  schedulePresenceSave()
}

function selectStayAwakePreset(seconds: number) {
  if (presenceSettings.value.graceSeconds === seconds) return
  presenceSettings.value.graceSeconds = seconds
  saveGlobalSettings()
}

function selectBrightnessComfortPreset(key: BrightnessComfortPresetKey) {
  const preset = BRIGHTNESS_COMFORT_PRESETS[key]
  const p = presenceSettings.value
  p.minBrightness = preset.minBrightness
  p.maxBrightness = preset.maxBrightness
  p.wakeFadeDurationMs = preset.wakeFadeDurationMs
  saveGlobalSettings()
}

function selectRoiConePreset(key: RoiConePresetKey) {
  const preset = ROI_CONE_PRESETS[key]
  const p = presenceSettings.value
  p.roiWidth = preset.roiWidth
  p.roiHeight = preset.roiHeight
  p.roiOffsetX = preset.roiOffsetX
  p.roiOffsetY = preset.roiOffsetY
  saveGlobalSettings()
}

type NumericPresenceField =
  | 'activeDistanceCm'
  | 'preWakeDistanceCm'
  | 'preWakeAbortMs'
  | 'graceSeconds'
  | 'cooldownSeconds'
  | 'roiWidth'
  | 'roiHeight'
  | 'roiOffsetX'
  | 'roiOffsetY'
  | 'wakeFadeDurationMs'
  | 'minBrightness'
  | 'maxBrightness'
  | 'manualBrightness'

function updatePresenceNumeric(field: NumericPresenceField, rawValue: string) {
  const parsed = parseInt(rawValue, 10)
  if (!Number.isFinite(parsed)) return
  const p = presenceSettings.value
  p[field] = parsed
  if (field === 'activeDistanceCm' && p.preWakeDistanceCm < p.activeDistanceCm) {
    p.preWakeDistanceCm = p.activeDistanceCm
  }
  if (field === 'preWakeDistanceCm' && p.preWakeDistanceCm < p.activeDistanceCm) {
    p.preWakeDistanceCm = p.activeDistanceCm
  }
  if (field === 'minBrightness' && p.maxBrightness < p.minBrightness) {
    p.maxBrightness = p.minBrightness
  }
  if (field === 'maxBrightness' && p.maxBrightness < p.minBrightness) {
    p.maxBrightness = p.minBrightness
  }
  schedulePresenceSave()
}

function resetPresenceDefaults() {
  globalSettings.value.presence = {
    ...DEFAULT_PRESENCE_SETTINGS,
    version: presenceSettings.value.version,
  }
  saveGlobalSettings()
  showToast('Presence settings reset to defaults')
}

const roiPreviewRect = computed(() => {
  const p = presenceSettings.value
  const w = Math.max(4, Math.min(16, Math.round(p.roiWidth)))
  const h = Math.max(4, Math.min(16, Math.round(p.roiHeight)))
  const rawLeft = Math.floor(8 + p.roiOffsetX - w / 2)
  const leftCol = Math.max(0, Math.min(16 - w, rawLeft))
  const rawTop = Math.floor(8 - p.roiOffsetY - h / 2)
  const topRow = Math.max(0, Math.min(16 - h, rawTop))
  return {
    leftPct: (leftCol / 16) * 100,
    topPct: (topRow / 16) * 100,
    widthPct: (w / 16) * 100,
    heightPct: (h / 16) * 100,
    centerLeftPct: ((leftCol + w / 2) / 16) * 100,
    centerTopPct: ((topRow + h / 2) / 16) * 100,
  }
})

function onKeydown(e: KeyboardEvent) {
  if (e.key !== 'Escape') return

  // If user is actively learning a key, let the OSD composable handle canceling learning
  if (osdState.value.learningAction) return

  const target = e.target as HTMLElement | null
  if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) {
    target.blur()
    return
  }

  e.preventDefault()
  handleBack()
}

onMounted(async () => {
  window.addEventListener('keydown', onKeydown)
  await refreshGoogleStatus()
  if (route.query.google === 'connected') {
    statusMessage.value = 'Google account connected'
  }
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown)
  if (toastTimeout) clearTimeout(toastTimeout)
  if (presenceSaveTimer) clearTimeout(presenceSaveTimer)
})
</script>

<template>
  <div class="settings-page">
    <transition name="toast-slide">
      <div
        v-if="toastMessage"
        class="ios-toast"
        :class="`ios-toast--${toastType}`"
        role="status"
        aria-live="polite"
      >
        <div class="ios-toast-icon">
          <span v-if="toastType === 'error'" key="toast-err"><i class="fa-solid fa-circle-exclamation"></i></span>
          <span v-else key="toast-ok"><i class="fa-solid fa-circle-check"></i></span>
        </div>
        <div class="ios-toast-text">{{ toastMessage }}</div>
      </div>
    </transition>
    <div class="settings-left">
      <div class="settings-page-header">
        <button type="button" class="back-btn-premium" @click="handleBack">
          <i class="fa-solid fa-arrow-left"></i>
          {{ activeSection === 'hardware' ? 'Back to Settings' : 'Back to Dashboard' }}
        </button>
        <h2>{{ activeSection === 'hardware' ? 'Hardware Keypad & Knob' : 'Settings' }}</h2>
      </div>

      <!-- 1. Your Routines (Primary Section) -->
      <section v-if="activeSection === 'general'" class="routines-section">
        <div class="routines-section-header">
          <h3><i class="fa-solid fa-clock section-heading-icon"></i>Your Routines</h3>
          <button type="button" class="add-routine-btn-premium" @click="addNewRoutine">+ New Routine</button>
        </div>

        <div v-if="!routines || routines.length === 0" class="routines-empty-state">
          <p>No routines created yet. Click "+ New Routine" to configure your morning or evening commute.</p>
        </div>

        <div class="routines-accordion" v-else>
          <div
            v-for="(item, idx) in routines"
            :key="item.id"
            class="routine-card routine-card--accordion"
            :class="{ 'routine-card--expanded': expandedRoutineId === item.id }"
          >
            <!-- Accordion Header -->
            <div
              class="routine-card__header routine-card__header--accordion"
              role="button"
              :aria-expanded="expandedRoutineId === item.id"
              tabindex="0"
              @click="toggleRoutineExpanded(item.id)"
              @keydown.enter.space.prevent="toggleRoutineExpanded(item.id)"
            >
              <div class="accordion-header__main">
                <div class="accordion-header__title-group">
                  <svg
                    class="accordion-chevron"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="2.5"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                    aria-hidden="true"
                  >
                    <polyline points="9 18 15 12 9 6"></polyline>
                  </svg>
                  <span class="routine-title">{{ item.name || ('Routine ' + (idx + 1)) }}</span>
                </div>

                <div class="accordion-header__meta">
                  <span class="routine-badge routine-badge--mode" :class="'routine-badge--' + (item.transportMode || 'bus')">
                    <span v-if="item.transportMode === 'car'" key="mode-car"><i class="fa-solid fa-car"></i></span>
                    <span v-else key="mode-bus"><i class="fa-solid fa-bus"></i></span>
                    <span>{{ item.transportMode === 'car' ? 'Car' : 'Transit' }}</span>
                  </span>

                  <span class="routine-badge routine-badge--days" v-if="item.activeDays && item.activeDays.length > 0">
                    <i class="fa-regular fa-calendar-days"></i>
                    <span>{{ formatActiveDays(item.activeDays) }}</span>
                  </span>

                  <span class="routine-badge routine-badge--arrival" v-if="item.arrivalTime">
                    <i class="fa-regular fa-clock"></i>
                    <span>{{ item.arrivalTime }}</span>
                  </span>
                </div>
              </div>
            </div>

            <!-- Accordion Body with Smooth CSS Grid Transition -->
            <div
              class="routine-accordion-panel"
              :class="{ 'routine-accordion-panel--open': expandedRoutineId === item.id }"
              :aria-hidden="expandedRoutineId !== item.id"
            >
              <div class="routine-accordion-panel__inner">
                <div class="routine-card__body">
                  <div class="routine-card__section">
                    <div class="routine-card__field">
                      <label class="field-label">Routine Name</label>
                      <input
                        type="text"
                        class="routine-name-input"
                        :value="item.name || ''"
                        placeholder="e.g. Work Commute"
                        @change="(e) => { item.name = (e.target as HTMLInputElement).value; updateRoutineItem(item); }"
                      />
                    </div>
                  </div>

                  <div class="routine-card__section">
                    <label class="field-label">Commute Transport Mode</label>
                    <div class="transport-segment transport-segment--mode">
                      <button
                        type="button"
                        class="segment-btn segment-btn--mode segment-btn--bus"
                        :class="{
                          active: item.transportMode === 'bus',
                          'segment-btn--faster': getRoutineComparison(item.id).fasterMode === 'bus'
                        }"
                        @click="item.transportMode = 'bus'; updateRoutineItem(item)"
                      >
                        <span class="segment-btn__label">
                          <i class="fa-solid fa-bus"></i>
                          <span>Public Transport</span>
                        </span>
                        <span
                          v-if="getRoutineComparison(item.id).state !== 'idle'"
                          class="segment-btn__meta"
                          :class="{ 'segment-btn__meta--faster': getRoutineComparison(item.id).fasterMode === 'bus' }"
                        >
                          <span v-if="getRoutineComparison(item.id).state === 'loading'" key="bus-loading" class="segment-btn__icon-wrap">
                            <i class="fa-solid fa-circle-notch fa-spin segment-btn__spinner" aria-hidden="true"></i>
                          </span>
                          <span v-else-if="getRoutineComparison(item.id).transitMinutes !== null" key="bus-dur" class="segment-btn__icon-wrap">
                            <span v-if="getRoutineComparison(item.id).fasterMode === 'bus'" key="bus-bolt" class="segment-btn__icon-wrap">
                              <i class="fa-solid fa-bolt segment-btn__bolt" aria-hidden="true"></i>
                            </span>
                            <span class="segment-btn__duration">{{ getRoutineComparison(item.id).transitMinutes }}m</span>
                          </span>
                          <span v-else key="bus-none" class="segment-btn__duration segment-btn__duration--muted">—</span>
                        </span>
                      </button>

                      <button
                        type="button"
                        class="segment-btn segment-btn--mode segment-btn--car"
                        :class="{
                          active: item.transportMode === 'car',
                          'segment-btn--faster': getRoutineComparison(item.id).fasterMode === 'car'
                        }"
                        @click="item.transportMode = 'car'; updateRoutineItem(item)"
                      >
                        <span class="segment-btn__label">
                          <i class="fa-solid fa-car"></i>
                          <span>Car</span>
                        </span>
                        <span
                          v-if="getRoutineComparison(item.id).state !== 'idle'"
                          class="segment-btn__meta"
                          :class="{ 'segment-btn__meta--faster': getRoutineComparison(item.id).fasterMode === 'car' }"
                        >
                          <span v-if="getRoutineComparison(item.id).state === 'loading'" key="car-loading" class="segment-btn__icon-wrap">
                            <i class="fa-solid fa-circle-notch fa-spin segment-btn__spinner" aria-hidden="true"></i>
                          </span>
                          <span v-else-if="getRoutineComparison(item.id).carMinutes !== null" key="car-dur" class="segment-btn__icon-wrap">
                            <span v-if="getRoutineComparison(item.id).fasterMode === 'car'" key="car-bolt" class="segment-btn__icon-wrap">
                              <i class="fa-solid fa-bolt segment-btn__bolt" aria-hidden="true"></i>
                            </span>
                            <span class="segment-btn__duration">{{ getRoutineComparison(item.id).carMinutes }}m</span>
                          </span>
                          <span v-else key="car-none" class="segment-btn__duration segment-btn__duration--muted">—</span>
                        </span>
                      </button>
                    </div>
                  </div>

                  <div class="routine-card__section">
                    <label class="field-label">Active on days</label>
                    <div class="days-pill-container">
                      <button
                        v-for="(dayStr, dayIdx) in daysOfWeek"
                        :key="dayIdx"
                        type="button"
                        class="day-pill"
                        :class="{ 'day-pill--active': item.activeDays?.includes(dayIdx) }"
                        @click="toggleDay(item, dayIdx)"
                      >
                        {{ dayStr }}
                      </button>
                    </div>
                  </div>

                  <div class="routine-card__section">
                    <label class="field-label">Target Arrival Time</label>
                    <p class="helper-text">The router will find a connection that gets you to the destination by this time.</p>
                    <div class="routine-arrival-row">
                      <TimePicker
                        :model-value="item.arrivalTime"
                        @update:model-value="(val) => {
                          item.arrivalTime = val;
                          if (item.startTime > val) item.startTime = val;
                          if (item.endTime < val) item.endTime = val;
                          updateRoutineItem(item);
                        }"
                      />
                      <button type="button" class="auto-configure-btn" @click="autoConfigure(item)">
                        <i class="fa-solid fa-wand-magic-sparkles"></i>
                        <span>Auto-Configure</span>
                      </button>
                    </div>
                  </div>

                  <div class="routine-card__section">
                    <div class="routine-card__field">
                      <label class="field-label">Start Address</label>
                      <AddressAutocomplete
                        :model-value="item.startAddress"
                        @update:model-value="(val) => {
                          if (item.startAddress !== val) {
                            item.startAddress = val;
                            item.startCoords = undefined;
                            updateRoutineItem(item);
                          }
                        }"
                        placeholder="e.g. Central Station"
                      />
                    </div>
                    <div class="routine-card__field">
                      <label class="field-label">Destination Address</label>
                      <AddressAutocomplete
                        :model-value="item.destination"
                        @update:model-value="(val) => {
                          if (item.destination !== val) {
                            item.destination = val;
                            item.destCoords = undefined;
                            updateRoutineItem(item);
                          }
                        }"
                        placeholder="e.g. City Center"
                      />
                    </div>
                  </div>

                  <!-- Collapsible Visibility Window & Alarms Disclosure -->
                  <div class="routine-advanced">
                    <button
                      type="button"
                      class="routine-advanced__toggle"
                      :aria-expanded="!!expandedAdvancedIds[item.id]"
                      @click="toggleAdvancedExpanded(item.id)"
                    >
                      <span class="routine-advanced__label">
                        <i class="fa-solid fa-sliders"></i>
                        <span>Visibility Window &amp; Alarms</span>
                      </span>
                      <span class="routine-advanced__right">
                        <span class="routine-advanced__summary">{{ formatAdvancedSummary(item) }}</span>
                        <svg
                          class="accordion-chevron"
                          :class="{ 'accordion-chevron--expanded': expandedAdvancedIds[item.id] }"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          stroke-width="2.5"
                          stroke-linecap="round"
                          stroke-linejoin="round"
                          aria-hidden="true"
                        >
                          <polyline points="9 18 15 12 9 6"></polyline>
                        </svg>
                      </span>
                    </button>

                    <div
                      class="routine-accordion-panel routine-accordion-panel--nested"
                      :class="{ 'routine-accordion-panel--open': expandedAdvancedIds[item.id] }"
                      :aria-hidden="!expandedAdvancedIds[item.id]"
                    >
                      <div class="routine-accordion-panel__inner">
                        <div class="routine-advanced__content">
                          <div class="routine-card__section">
                            <label class="field-label">Dashboard Visibility Window</label>
                            <p class="helper-text">When should this routine be displayed on your dashboard?</p>
                            <div class="routine-time-range">
                              <TimePicker
                                :model-value="item.startTime"
                                :max-time="item.arrivalTime"
                                @update:model-value="(val) => {
                                  item.startTime = val;
                                  updateRoutineItem(item);
                                }"
                              />
                              <span class="routine-time-range__sep">to</span>
                              <TimePicker
                                :model-value="item.endTime"
                                :min-time="item.arrivalTime"
                                @update:model-value="(val) => {
                                  item.endTime = val;
                                  updateRoutineItem(item);
                                }"
                              />
                            </div>
                          </div>

                          <div class="routine-card__section">
                            <div class="alarms-header">
                              <label class="field-label">Linked Alarms</label>
                              <button type="button" class="add-alarm-btn" @click="addAlarm(item); updateRoutineItem(item)">+ Add Alarm</button>
                            </div>
                            <div class="alarms-list" v-if="item.alarms && item.alarms.length > 0">
                              <div v-for="alarm in item.alarms" :key="alarm.id" class="alarm-pill">
                                <TimePicker
                                  :model-value="alarm.time"
                                  @update:model-value="(val) => { alarm.time = val; updateRoutineItem(item) }"
                                />
                                <label class="alarm-toggle">
                                  <input
                                    type="checkbox"
                                    :checked="alarm.enabled"
                                    @change="(e) => { alarm.enabled = (e.target as HTMLInputElement).checked; updateRoutineItem(item) }"
                                  />
                                  <span class="slider"></span>
                                </label>
                                <button type="button" class="remove-alarm-btn" @click="removeAlarm(item, alarm.id); updateRoutineItem(item)" aria-label="Remove alarm">
                                  <i class="fa-solid fa-xmark"></i>
                                </button>
                              </div>
                            </div>
                            <div v-else class="alarms-empty">No alarms set</div>
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>

                  <!-- Routine Footer Delete Row -->
                  <div class="routine-card__footer">
                    <button
                      type="button"
                      class="delete-routine-btn delete-routine-btn--footer"
                      aria-label="Delete routine"
                      @click="handleDeleteRoutine(item.id)"
                    >
                      <i class="fa-regular fa-trash-can"></i>
                      <span>Delete Routine</span>
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      <!-- 2. Dashboard & Display -->
      <section v-if="activeSection === 'general'" class="routines-section">
        <div class="routines-section-header">
          <h3><i class="fa-solid fa-display section-heading-icon"></i>Dashboard &amp; Display</h3>
        </div>
        <div class="routine-card">
          <div class="settings-card-body">
            <div class="settings-row">
              <div class="settings-row__info">
                <label class="settings-row__title">Clock Type</label>
                <p class="helper-text">Choose how the time is displayed on your dashboard.</p>
              </div>
              <div class="settings-control">
                <div class="transport-segment">
                  <button
                    type="button"
                    class="segment-btn"
                    :class="{ active: globalSettings.clockType === 'digital' }"
                    @click="() => { getGlobalSettings().clockType = 'digital'; saveGlobalSettings() }"
                  >
                    Digital
                  </button>
                  <button
                    type="button"
                    class="segment-btn"
                    :class="{ active: globalSettings.clockType === 'analog' }"
                    @click="() => { getGlobalSettings().clockType = 'analog'; saveGlobalSettings() }"
                  >
                    Analog
                  </button>
                </div>
              </div>
            </div>

            <div class="settings-row settings-row--divided">
              <div class="settings-row__info">
                <label class="settings-row__title">Information Cycle Speed</label>
                <p class="helper-text">Set how fast the dashboard cycles through upcoming connections.</p>
              </div>
              <div class="settings-control settings-control--slider">
                <input
                  type="range"
                  min="1"
                  max="5"
                  :value="displaySpeedNumber"
                  @input="(e) => { displaySpeedNumber = parseInt((e.target as HTMLInputElement).value) }"
                  class="premium-slider"
                />
                <span class="slider-value-label">{{ currentDisplaySpeedLabel }}</span>
              </div>
            </div>

            <div class="settings-row settings-row--divided">
              <div class="settings-row__info">
                <label class="settings-row__title">Weather Location</label>
                <p class="helper-text">Set your default city for local weather updates.</p>
              </div>
              <div class="settings-control">
                <AddressAutocomplete
                  v-model="globalSettings.weatherLocation"
                  placeholder="e.g. Linz, Austria"
                  @update:modelValue="saveGlobalSettings"
                />
              </div>
            </div>

            <div class="settings-row settings-row--divided">
              <div class="settings-row__info">
                <label class="settings-row__title">Theme Appearance</label>
                <p class="helper-text">Switch between light and dark mode, or set an automatic schedule.</p>
              </div>
              <div class="settings-control settings-control--wide">
                <div class="transport-segment">
                  <button
                    type="button"
                    class="segment-btn"
                    :class="{ active: globalSettings.theme === 'light' }"
                    @click="() => { getGlobalSettings().theme = 'light'; saveGlobalSettings() }"
                  >
                    <i class="fa-solid fa-sun"></i>
                    <span>Light</span>
                  </button>
                  <button
                    type="button"
                    class="segment-btn"
                    :class="{ active: globalSettings.theme === 'dark' }"
                    @click="() => { getGlobalSettings().theme = 'dark'; saveGlobalSettings() }"
                  >
                    <i class="fa-solid fa-moon"></i>
                    <span>Dark</span>
                  </button>
                  <button
                    type="button"
                    class="segment-btn"
                    :class="{ active: globalSettings.theme === 'auto' }"
                    @click="() => { getGlobalSettings().theme = 'auto'; saveGlobalSettings() }"
                  >
                    <i class="fa-solid fa-clock"></i>
                    <span>Auto</span>
                  </button>
                </div>
              </div>
            </div>

            <div v-if="globalSettings.theme === 'auto'" class="settings-theme-schedule">
              <div class="routine-card__field">
                <label class="field-label field-label--subtle">Light Mode Starts</label>
                <TimePicker
                  :model-value="globalSettings.themeSchedule?.light || '07:00'"
                  @update:model-value="(val) => {
                    if (!globalSettings.themeSchedule) globalSettings.themeSchedule = { light: '07:00', dark: '19:00' };
                    globalSettings.themeSchedule.light = val;
                    saveGlobalSettings();
                  }"
                />
              </div>
              <div class="routine-card__field">
                <label class="field-label field-label--subtle">Dark Mode Starts</label>
                <TimePicker
                  :model-value="globalSettings.themeSchedule?.dark || '19:00'"
                  @update:model-value="(val) => {
                    if (!globalSettings.themeSchedule) globalSettings.themeSchedule = { light: '07:00', dark: '19:00' };
                    globalSettings.themeSchedule.dark = val;
                    saveGlobalSettings();
                  }"
                />
              </div>
            </div>
          </div>
        </div>

        <!-- Display Wake & Brightness Card -->
        <div class="routine-card presence-settings-card">
          <div class="settings-card-body">
            <div class="presence-card-header">
              <div class="presence-card-header__title">
                <i class="fa-solid fa-sun"></i>
                <span>Display Wake &amp; Brightness</span>
              </div>
              <button
                type="button"
                class="presence-reset-btn"
                @click="resetPresenceDefaults"
              >
                Reset defaults
              </button>
            </div>

            <!-- Primary View: Auto-Wake Toggle -->
            <div class="settings-row">
              <div class="settings-row__info">
                <label class="settings-row__title">Auto-Wake Display</label>
                <p class="helper-text">Automatically wake and sleep the kiosk screen when you walk up.</p>
              </div>
              <label class="alarm-toggle">
                <input
                  type="checkbox"
                  :checked="presenceSettings.enabled"
                  @change="togglePresenceEnabled"
                />
                <span class="slider"></span>
              </label>
            </div>

            <!-- Primary Wake-Related Controls (muted when Auto-Wake is off) -->
            <div class="presence-controls-group" :class="{ 'presence-controls-group--muted': !presenceSettings.enabled }">
              <div class="settings-row settings-row--divided">
                <div class="settings-row__info">
                  <label class="settings-row__title">Wake Distance</label>
                  <p class="helper-text">
                    Wakes the screen when you step within range. Pre-wake zone auto-adjusts ({{ formatWakeDistanceMeters(presenceSettings.preWakeDistanceCm) }}).
                  </p>
                </div>
                <div class="settings-control settings-control--slider">
                  <input
                    type="range"
                    min="30"
                    max="350"
                    step="5"
                    :value="presenceSettings.activeDistanceCm"
                    @input="(e) => updateSimpleWakeDistance((e.target as HTMLInputElement).value)"
                    class="premium-slider"
                  />
                  <span class="slider-value-label">{{ formatWakeDistanceMeters(presenceSettings.activeDistanceCm) }}</span>
                </div>
              </div>

              <div class="settings-row settings-row--divided presence-row--chips">
                <div class="settings-row__info">
                  <label class="settings-row__title">Stay Awake</label>
                  <p class="helper-text">How long the screen stays on after you step away.</p>
                </div>
                <div class="presence-chips-group" role="group" aria-label="Stay awake duration">
                  <button
                    v-for="preset in STAY_AWAKE_PRESETS"
                    :key="preset.key"
                    type="button"
                    class="presence-chip"
                    :class="{ 'presence-chip--active': activeStayAwakePreset === preset.key }"
                    @click="selectStayAwakePreset(preset.seconds)"
                  >
                    {{ preset.label }}
                  </button>
                  <button
                    v-if="activeStayAwakePreset === 'custom'"
                    type="button"
                    class="presence-chip presence-chip--custom"
                    title="Edit exact duration in Fine-Tune drawer"
                    @click="isAdvancedTimingOpen = true"
                  >
                    Custom ({{ formatGraceShort(presenceSettings.graceSeconds) }})
                  </button>
                </div>
              </div>

              <div class="settings-row settings-row--divided">
                <div class="settings-row__info">
                  <label class="settings-row__title">Keep Awake During Routines</label>
                  <p class="helper-text">Keeps the display on while any scheduled SmartHub routine is active.</p>
                </div>
                <label class="alarm-toggle">
                  <input
                    type="checkbox"
                    :checked="presenceSettings.routineWakeEnabled"
                    @change="toggleRoutineWakeEnabled"
                  />
                  <span class="slider"></span>
                </label>
              </div>
            </div>

            <!-- Primary Brightness & Fade Controls (stay active even when Auto-Wake is off) -->
            <div class="presence-brightness-section">
              <div class="settings-row settings-row--divided presence-row--chips">
                <div class="settings-row__info">
                  <label class="settings-row__title">Brightness</label>
                  <p class="helper-text">Match room lighting automatically via KNX sensors, or set a fixed level.</p>
                </div>
                <div class="presence-chips-group presence-chips-group--mode" role="group" aria-label="Brightness mode">
                  <button
                    type="button"
                    class="presence-chip"
                    :class="{ 'presence-chip--active': presenceSettings.autoBrightnessEnabled }"
                    @click="setAutoBrightnessMode(true)"
                  >
                    Auto (Room &amp; Sun)
                  </button>
                  <button
                    type="button"
                    class="presence-chip"
                    :class="{ 'presence-chip--active': !presenceSettings.autoBrightnessEnabled }"
                    @click="setAutoBrightnessMode(false)"
                  >
                    Manual
                  </button>
                </div>
              </div>

              <div
                v-if="presenceSettings.autoBrightnessEnabled"
                class="settings-row settings-row--divided presence-row--chips"
              >
                <div class="settings-row__info">
                  <label class="settings-row__title">Comfort</label>
                  <p class="helper-text">
                    Auto-scales between {{ presenceSettings.minBrightness }}% (night) and {{ presenceSettings.maxBrightness }}% (day).
                  </p>
                </div>
                <div class="presence-chips-group" role="group" aria-label="Brightness comfort preset">
                  <button
                    v-for="preset in BRIGHTNESS_COMFORT_LIST"
                    :key="preset.key"
                    type="button"
                    class="presence-chip"
                    :class="{ 'presence-chip--active': activeBrightnessComfortPreset === preset.key }"
                    @click="selectBrightnessComfortPreset(preset.key)"
                  >
                    {{ preset.label }}
                  </button>
                  <button
                    v-if="activeBrightnessComfortPreset === 'custom'"
                    type="button"
                    class="presence-chip presence-chip--custom"
                    title="Edit exact brightness range in Fine-Tune drawer"
                    @click="isAdvancedTimingOpen = true"
                  >
                    Custom ({{ presenceSettings.minBrightness }}–{{ presenceSettings.maxBrightness }}%)
                  </button>
                </div>
              </div>

              <div v-else class="settings-row settings-row--divided">
                <div class="settings-row__info">
                  <label class="settings-row__title">Display Brightness</label>
                  <p class="helper-text">Fixed backlight brightness when Auto mode is off (0–100%).</p>
                </div>
                <div class="settings-control settings-control--slider">
                  <input
                    type="range"
                    min="0"
                    max="100"
                    step="1"
                    :value="presenceSettings.manualBrightness"
                    @input="(e) => updatePresenceNumeric('manualBrightness', (e.target as HTMLInputElement).value)"
                    class="premium-slider"
                  />
                  <span class="slider-value-label">{{ presenceSettings.manualBrightness }}%</span>
                </div>
              </div>

              <div class="settings-row settings-row--divided">
                <div class="settings-row__info">
                  <label class="settings-row__title">Soft Wake Fade</label>
                  <p class="helper-text">Fades the backlight in gently over HDMI DDC/CI when waking up.</p>
                </div>
                <label class="alarm-toggle">
                  <input
                    type="checkbox"
                    :checked="presenceSettings.wakeFadeEnabled"
                    @change="toggleWakeFadeEnabled"
                  />
                  <span class="slider"></span>
                </label>
              </div>
            </div>

            <!-- Collapsed-by-default Engineering Drawers -->
            <div class="presence-drawers">
              <!-- Drawer 1: Fine-Tune Zones, Timing & Brightness -->
              <div class="presence-drawer">
                <button
                  type="button"
                  class="presence-drawer__header"
                  :aria-expanded="isAdvancedTimingOpen"
                  @click="isAdvancedTimingOpen = !isAdvancedTimingOpen"
                >
                  <span class="presence-drawer__title">
                    <i class="fa-solid fa-sliders"></i>
                    <span>Fine-Tune Zones, Timing &amp; Brightness</span>
                  </span>
                  <span class="presence-drawer__meta">
                    <span class="presence-drawer__badge">{{ advancedTimingSummary }}</span>
                    <i
                      class="fa-solid fa-chevron-down presence-drawer__chevron"
                      :class="{ 'presence-drawer__chevron--open': isAdvancedTimingOpen }"
                    ></i>
                  </span>
                </button>

                <div v-if="isAdvancedTimingOpen" class="presence-drawer__content">
                  <div class="presence-controls-group" :class="{ 'presence-controls-group--muted': !presenceSettings.enabled }">
                    <div class="settings-row">
                      <div class="settings-row__info">
                        <label class="settings-row__title">Pre-Wake Zone Distance</label>
                        <p class="helper-text">Powers the display board early as you approach ({{ presenceSettings.activeDistanceCm }}–400 cm).</p>
                      </div>
                      <div class="settings-control settings-control--slider">
                        <input
                          type="range"
                          :min="presenceSettings.activeDistanceCm"
                          max="400"
                          step="5"
                          :value="presenceSettings.preWakeDistanceCm"
                          @input="(e) => updatePresenceNumeric('preWakeDistanceCm', (e.target as HTMLInputElement).value)"
                          class="premium-slider"
                        />
                        <span class="slider-value-label">{{ presenceSettings.preWakeDistanceCm }} cm</span>
                      </div>
                    </div>

                    <div class="settings-row settings-row--divided">
                      <div class="settings-row__info">
                        <label class="settings-row__title">Pre-Wake Abort Cutoff</label>
                        <p class="helper-text">Cuts power if you pass by without entering the Active Zone (~2000 ms recommended).</p>
                      </div>
                      <div class="settings-control settings-control--slider">
                        <input
                          type="range"
                          min="1000"
                          max="2500"
                          step="100"
                          :value="presenceSettings.preWakeAbortMs"
                          @input="(e) => updatePresenceNumeric('preWakeAbortMs', (e.target as HTMLInputElement).value)"
                          class="premium-slider"
                        />
                        <span class="slider-value-label">{{ presenceSettings.preWakeAbortMs }} ms</span>
                      </div>
                    </div>

                    <div class="settings-row settings-row--divided">
                      <div class="settings-row__info">
                        <label class="settings-row__title">Grace Delay (Exact)</label>
                        <p class="helper-text">Exact time the screen stays awake after you leave (5–300 s).</p>
                      </div>
                      <div class="settings-control settings-control--slider">
                        <input
                          type="range"
                          min="5"
                          max="300"
                          step="5"
                          :value="presenceSettings.graceSeconds"
                          @input="(e) => updatePresenceNumeric('graceSeconds', (e.target as HTMLInputElement).value)"
                          class="premium-slider"
                        />
                        <span class="slider-value-label">{{ presenceSettings.graceSeconds }} s</span>
                      </div>
                    </div>

                    <div class="settings-row settings-row--divided">
                      <div class="settings-row__info">
                        <label class="settings-row__title">Minimum OFF Cooldown</label>
                        <p class="helper-text">Minimum off duration (&ge; 3 s) so display capacitors discharge cleanly before re-wake.</p>
                      </div>
                      <div class="settings-control settings-control--slider">
                        <input
                          type="range"
                          min="3"
                          max="30"
                          step="1"
                          :value="presenceSettings.cooldownSeconds"
                          @input="(e) => updatePresenceNumeric('cooldownSeconds', (e.target as HTMLInputElement).value)"
                          class="premium-slider"
                        />
                        <span class="slider-value-label">{{ presenceSettings.cooldownSeconds }} s</span>
                      </div>
                    </div>
                  </div>

                  <div class="settings-row settings-row--divided">
                    <div class="settings-row__info">
                      <label class="settings-row__title">Wake Fade Duration</label>
                      <p class="helper-text">Ramp duration from 0% to target brightness on wake (0–2500 ms).</p>
                    </div>
                    <div class="settings-control settings-control--slider">
                      <input
                        type="range"
                        min="0"
                        max="2500"
                        step="100"
                        :value="presenceSettings.wakeFadeDurationMs"
                        @input="(e) => updatePresenceNumeric('wakeFadeDurationMs', (e.target as HTMLInputElement).value)"
                        class="premium-slider"
                      />
                      <span class="slider-value-label">{{ presenceSettings.wakeFadeDurationMs }} ms</span>
                    </div>
                  </div>

                  <div class="settings-row settings-row--divided">
                    <div class="settings-row__info">
                      <label class="settings-row__title">Minimum Brightness (Night)</label>
                      <p class="helper-text">Gentle floor used in a dark room when Auto brightness is on (0–80%).</p>
                    </div>
                    <div class="settings-control settings-control--slider">
                      <input
                        type="range"
                        min="0"
                        max="80"
                        step="1"
                        :value="presenceSettings.minBrightness"
                        @input="(e) => updatePresenceNumeric('minBrightness', (e.target as HTMLInputElement).value)"
                        class="premium-slider"
                      />
                      <span class="slider-value-label">{{ presenceSettings.minBrightness }}%</span>
                    </div>
                  </div>

                  <div class="settings-row settings-row--divided">
                    <div class="settings-row__info">
                      <label class="settings-row__title">Maximum Brightness (Day)</label>
                      <p class="helper-text">Upper brightness cap in daylight ({{ presenceSettings.minBrightness }}–100%).</p>
                    </div>
                    <div class="settings-control settings-control--slider">
                      <input
                        type="range"
                        :min="presenceSettings.minBrightness"
                        max="100"
                        step="1"
                        :value="presenceSettings.maxBrightness"
                        @input="(e) => updatePresenceNumeric('maxBrightness', (e.target as HTMLInputElement).value)"
                        class="premium-slider"
                      />
                      <span class="slider-value-label">{{ presenceSettings.maxBrightness }}%</span>
                    </div>
                  </div>
                </div>
              </div>

              <!-- Drawer 2: Sensor Cone Aiming (SPAD ROI) -->
              <div class="presence-drawer">
                <button
                  type="button"
                  class="presence-drawer__header"
                  :aria-expanded="isRoiOpen"
                  @click="isRoiOpen = !isRoiOpen"
                >
                  <span class="presence-drawer__title">
                    <i class="fa-solid fa-crosshairs"></i>
                    <span>Sensor Cone Aiming (SPAD ROI)</span>
                  </span>
                  <span class="presence-drawer__meta">
                    <span class="presence-drawer__badge">{{ roiSummary }}</span>
                    <i
                      class="fa-solid fa-chevron-down presence-drawer__chevron"
                      :class="{ 'presence-drawer__chevron--open': isRoiOpen }"
                    ></i>
                  </span>
                </button>

                <div
                  v-if="isRoiOpen"
                  class="presence-drawer__content presence-roi-section"
                  :class="{ 'presence-controls-group--muted': !presenceSettings.enabled }"
                >
                  <p class="helper-text">Narrow or aim the VL53L1X sensing cone to ignore doorways or hallways.</p>

                  <div class="presence-chips-group presence-chips-group--roi" role="group" aria-label="Sensor cone presets">
                    <button
                      v-for="preset in ROI_CONE_LIST"
                      :key="preset.key"
                      type="button"
                      class="presence-chip"
                      :class="{ 'presence-chip--active': activeRoiPreset === preset.key }"
                      @click="selectRoiConePreset(preset.key)"
                    >
                      {{ preset.label }}
                    </button>
                    <span
                      v-if="activeRoiPreset === 'custom'"
                      class="presence-chip presence-chip--custom presence-chip--static"
                    >
                      Custom
                    </span>
                  </div>

                  <div class="presence-roi-layout">
                    <div class="presence-roi-sliders">
                      <div class="presence-roi-slider-row">
                        <span class="presence-roi-label">Width (SPADs)</span>
                        <input
                          type="range"
                          min="4"
                          max="16"
                          step="1"
                          :value="presenceSettings.roiWidth"
                          @input="(e) => updatePresenceNumeric('roiWidth', (e.target as HTMLInputElement).value)"
                          class="premium-slider"
                        />
                        <span class="slider-value-label presence-roi-val">{{ presenceSettings.roiWidth }}</span>
                      </div>
                      <div class="presence-roi-slider-row">
                        <span class="presence-roi-label">Height (SPADs)</span>
                        <input
                          type="range"
                          min="4"
                          max="16"
                          step="1"
                          :value="presenceSettings.roiHeight"
                          @input="(e) => updatePresenceNumeric('roiHeight', (e.target as HTMLInputElement).value)"
                          class="premium-slider"
                        />
                        <span class="slider-value-label presence-roi-val">{{ presenceSettings.roiHeight }}</span>
                      </div>
                      <div class="presence-roi-slider-row">
                        <span class="presence-roi-label">Aim X (L / R)</span>
                        <input
                          type="range"
                          min="-6"
                          max="6"
                          step="1"
                          :value="presenceSettings.roiOffsetX"
                          @input="(e) => updatePresenceNumeric('roiOffsetX', (e.target as HTMLInputElement).value)"
                          class="premium-slider"
                        />
                        <span class="slider-value-label presence-roi-val">{{ presenceSettings.roiOffsetX > 0 ? `+${presenceSettings.roiOffsetX}` : presenceSettings.roiOffsetX }}</span>
                      </div>
                      <div class="presence-roi-slider-row">
                        <span class="presence-roi-label">Aim Y (D / U)</span>
                        <input
                          type="range"
                          min="-6"
                          max="6"
                          step="1"
                          :value="presenceSettings.roiOffsetY"
                          @input="(e) => updatePresenceNumeric('roiOffsetY', (e.target as HTMLInputElement).value)"
                          class="premium-slider"
                        />
                        <span class="slider-value-label presence-roi-val">{{ presenceSettings.roiOffsetY > 0 ? `+${presenceSettings.roiOffsetY}` : presenceSettings.roiOffsetY }}</span>
                      </div>
                    </div>

                    <div class="presence-roi-preview-wrap" aria-label="16 by 16 SPAD ROI preview">
                      <div class="presence-roi-grid">
                        <div
                          class="presence-roi-box"
                          :style="{
                            left: `${roiPreviewRect.leftPct}%`,
                            top: `${roiPreviewRect.topPct}%`,
                            width: `${roiPreviewRect.widthPct}%`,
                            height: `${roiPreviewRect.heightPct}%`,
                          }"
                        ></div>
                        <div
                          class="presence-roi-center"
                          :style="{
                            left: `${roiPreviewRect.centerLeftPct}%`,
                            top: `${roiPreviewRect.centerTopPct}%`,
                          }"
                        ></div>
                      </div>
                      <span class="presence-roi-caption">
                        {{ presenceSettings.roiWidth }}&times;{{ presenceSettings.roiHeight }} &middot; ({{ presenceSettings.roiOffsetX }}, {{ presenceSettings.roiOffsetY }})
                      </span>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      <!-- 3. Consolidated System Card -->
      <section v-if="activeSection === 'general'" class="routines-section">
        <div class="routines-section-header">
          <h3><i class="fa-solid fa-gear section-heading-icon"></i>System</h3>
        </div>

        <div class="routine-card system-card">
          <!-- Hardware Keypad & Knob Navigation Row -->
          <div
            class="system-row system-row--nav"
            role="button"
            tabindex="0"
            aria-label="Open Hardware Keypad and Knob Settings"
            @click="setSection('hardware')"
            @keydown.enter.space.prevent="setSection('hardware')"
          >
            <div class="system-row__lead">
              <div class="nav-icon-badge">
                <i class="fa-solid fa-keyboard"></i>
              </div>
              <div class="settings-row__info">
                <div class="nav-card-title">Hardware Keypad &amp; Knob</div>
                <p class="helper-text">Configure 6-button USB keypad mappings and rotary knob slot order</p>
              </div>
            </div>
            <div class="system-row__trail">
              <span class="nav-card-action">Configure</span>
              <svg class="accordion-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <polyline points="9 18 15 12 9 6"></polyline>
              </svg>
            </div>
          </div>

          <!-- Developer Status HUD Overlay Toggle Row -->
          <div class="system-row system-row--divided">
            <div class="settings-row__info">
              <label class="settings-row__title">Status HUD Overlay</label>
              <p class="helper-text">Display high-contrast KNX router &amp; API health diagnostics in top screen corners</p>
            </div>
            <label class="alarm-toggle">
              <input
                type="checkbox"
                :checked="globalSettings.devOverlayEnabled"
                @change="toggleDevOverlay"
              />
              <span class="slider"></span>
            </label>
          </div>

          <!-- SmartHub Account & Logout Row -->
          <div class="system-row system-row--divided system-row--account">
            <div class="settings-row__info">
              <label class="settings-row__title">SmartHub Account</label>
              <p class="helper-text">
                <template v-if="userEmail">Signed in as <strong>{{ userEmail }}</strong></template>
                <template v-else>Logged in on this device</template>
              </p>
            </div>
            <button type="button" class="delete-routine-btn" @click="handleLogout">
              Logout
            </button>
          </div>
        </div>
      </section>

      <!-- Hardware Keypad & Knob Mapping (Dedicated Sub-View) -->
      <section v-if="activeSection === 'hardware'" class="routines-section">
        <div class="routines-section-header">
          <h3><i class="fa-solid fa-keyboard section-heading-icon"></i>Hardware Keypad &amp; Knob Mapping</h3>
          <button type="button" class="add-routine-btn-premium" @click="resetKeymapToDefaults">
            Reset Defaults
          </button>
        </div>

        <div class="routine-card">
          <div class="settings-card-body hardware-card-body">
            <p class="helper-text hardware-intro">
              Click a key badge below, then press one of the 6 buttons or click/turn the rotary knob on your USB keypad to bind it. All 6 buttons execute immediately (`0ms`). Press <b>Esc</b> to cancel learning.
            </p>

            <div
              v-for="(meta, idx) in OSD_ACTION_METADATA"
              :key="meta.action"
              class="hardware-row"
              :class="{ 'hardware-row--divided': idx > 0 }"
            >
              <div class="hardware-row__info">
                <label class="hardware-row__title">
                  <i :class="meta.icon" class="hardware-row__icon"></i>
                  <span>{{ meta.label }}</span>
                </label>
                <p class="helper-text hardware-row__desc">{{ meta.description }}</p>
              </div>

              <div class="hardware-row__actions">
                <button
                  type="button"
                  class="hardware-action-btn"
                  title="Test this OSD action"
                  @click="triggerOsdAction(meta.action)"
                >
                  Test
                </button>
                <button
                  type="button"
                  class="add-routine-btn-premium hardware-key-btn"
                  :class="{ 'hardware-key-btn--learning': osdState.learningAction === meta.action }"
                  @click="toggleLearnAction(meta.action)"
                >
                  {{
                    osdState.learningAction === meta.action
                      ? 'Press key / knob...'
                      : osdState.keymap[meta.action]
                  }}
                </button>
              </div>
            </div>
          </div>
        </div>

        <div class="routines-section-header hardware-subheader">
          <h3><i class="fa-solid fa-list-ol section-heading-icon"></i>Rotary Knob Click Cycle Order (Slots 1–3)</h3>
        </div>

        <div class="routine-card">
          <div class="settings-card-body hardware-card-body">
            <p class="helper-text hardware-intro">
              Configure the order of the 3 rotary knob light modes when clicking the knob (`1st click → 2nd click → 3rd click → 4th click closes`). Blinds are controlled directly via Buttons 2 &amp; 3 (short press = 1 slat step / stop, hold 0.4s = full up/down).
            </p>

            <div
              v-for="(slotKey, idx) in osdState.slotOrder"
              :key="slotKey"
              class="hardware-row"
              :class="{ 'hardware-row--divided': idx > 0 }"
            >
              <div class="hardware-row__info">
                <label class="hardware-row__title">
                  <span class="hardware-slot-badge">{{ idx + 1 }}</span>
                  <i :class="KNOB_SLOT_METADATA[slotKey].icon" class="hardware-row__icon"></i>
                  <span>{{ KNOB_SLOT_METADATA[slotKey].label }}</span>
                </label>
                <p class="helper-text hardware-row__desc hardware-row__desc--slot">{{ KNOB_SLOT_METADATA[slotKey].description }}</p>
              </div>

              <div class="hardware-row__actions">
                <button
                  type="button"
                  class="hardware-action-btn"
                  title="Preview this slot in the center HUD"
                  @click="enterSlotByIndex(idx)"
                >
                  Preview
                </button>
                <button
                  type="button"
                  class="hardware-action-btn"
                  :disabled="idx === 0"
                  title="Move slot up"
                  aria-label="Move slot up"
                  @click="moveKnobSlot(idx, -1)"
                >
                  <i class="fa-solid fa-arrow-up"></i>
                </button>
                <button
                  type="button"
                  class="hardware-action-btn"
                  :disabled="idx === osdState.slotOrder.length - 1"
                  title="Move slot down"
                  aria-label="Move slot down"
                  @click="moveKnobSlot(idx, 1)"
                >
                  <i class="fa-solid fa-arrow-down"></i>
                </button>
              </div>
            </div>
          </div>
        </div>
      </section>

      <p v-if="statusMessage" class="settings-status">{{ statusMessage }}</p>
    </div>

    <div class="settings-right"></div>
  </div>
</template>

<style scoped>
.toast-slide-enter-active, .toast-slide-leave-active {
  transition: all 0.35s cubic-bezier(0.175, 0.885, 0.32, 1.275);
}
.toast-slide-enter-from, .toast-slide-leave-to {
  opacity: 0;
  transform: translate(-50%, -20px) scale(0.95);
}
.toast-slide-enter-to, .toast-slide-leave-from {
  opacity: 1;
  transform: translate(-50%, 0) scale(1);
}

.ios-toast {
  position: fixed;
  top: 28px;
  left: 50%;
  transform: translateX(-50%);
  max-width: calc(100vw - 32px);
  width: max-content;
  background: var(--bg-surface);
  padding: 12px 20px;
  border-radius: 999px;
  box-shadow: var(--shadow-overlay);
  display: flex;
  align-items: center;
  gap: 10px;
  z-index: 9999;
  border: 1px solid var(--border-base);
}

.ios-toast--success .ios-toast-icon {
  color: var(--weather-dest-color);
}

.ios-toast--error {
  border-color: rgba(239, 68, 68, 0.4);
  background: var(--bg-surface);
}

.ios-toast--error .ios-toast-icon {
  color: var(--color-error);
}

.ios-toast-icon {
  font-size: 1.15rem;
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
}

.ios-toast-text {
  font-size: 0.92rem;
  font-weight: 600;
  color: var(--text-primary-strong);
  letter-spacing: -0.01em;
  line-height: 1.35;
}

.auto-configure-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  background: linear-gradient(135deg, var(--color-primary), #8b5cf6);
  color: #ffffff;
  border: none;
  border-radius: 12px;
  padding: 9px 14px;
  font-size: 0.85rem;
  font-weight: 600;
  cursor: pointer;
  box-shadow: 0 4px 12px rgba(99, 102, 241, 0.2);
  transition: transform 0.2s, box-shadow 0.2s;
  white-space: nowrap;
}
.auto-configure-btn:hover:not(:disabled) {
  transform: translateY(-1px);
  box-shadow: 0 6px 16px rgba(99, 102, 241, 0.3);
}
.auto-configure-btn:active:not(:disabled) {
  transform: scale(0.95);
  box-shadow: 0 2px 6px rgba(99, 102, 241, 0.2);
  transition: transform 0.05s, box-shadow 0.05s;
}
.auto-configure-btn:disabled {
  background: var(--border-base);
  color: var(--text-light);
  box-shadow: none;
  cursor: not-allowed;
}

.settings-page {
  display: flex;
  justify-content: center;
  padding: 32px;
  align-items: flex-start;
  min-height: 100vh;
  overflow-y: auto;
  overflow-x: hidden;
  box-sizing: border-box;
}

.settings-left {
  width: 100%;
  max-width: 640px;
  display: flex;
  flex-direction: column;
  gap: 24px;
  background: transparent;
  padding: 0;
  border-radius: 0;
  box-shadow: none;
  margin: 0 auto;
  min-width: 0;
}

.settings-right {
  display: none;
}

.section-heading-icon {
  color: var(--color-primary);
  margin-right: 8px;
}

.premium-slider {
  -webkit-appearance: none;
  appearance: none;
  width: 100%;
  height: 6px;
  border-radius: 3px;
  background: var(--border-base);
  outline: none;
  transition: background 0.2s;
}

.premium-slider::-webkit-slider-thumb {
  -webkit-appearance: none;
  appearance: none;
  width: 18px;
  height: 18px;
  border-radius: 50%;
  background: var(--color-primary);
  cursor: pointer;
  box-shadow: 0 2px 4px rgba(0, 0, 0, 0.15);
  transition: transform 0.1s ease, background-color 0.2s;
}

.premium-slider::-webkit-slider-thumb:hover {
  transform: scale(1.2);
  background: #2563eb;
}

.premium-slider::-moz-range-thumb {
  width: 18px;
  height: 18px;
  border: none;
  border-radius: 50%;
  background: var(--color-primary);
  cursor: pointer;
  box-shadow: 0 2px 4px rgba(0, 0, 0, 0.15);
  transition: transform 0.1s ease, background-color 0.2s;
}

.premium-slider::-moz-range-thumb:hover {
  transform: scale(1.2);
  background: #2563eb;
}

button {
  padding: 8px 12px;
  border-radius: 8px;
  border: none;
  background: var(--border-strong);
  color: var(--text-primary-strong);
  cursor: pointer;
}

button:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.settings-page-header {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-bottom: 4px;
}

.settings-page-header h2 {
  font-size: 2rem;
  font-weight: 700;
  color: var(--text-primary-strong);
  margin: 0;
}

.back-btn-premium {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  background: transparent;
  color: var(--text-muted);
  border: none;
  font-size: 0.95rem;
  font-weight: 500;
  padding: 0;
  cursor: pointer;
  transition: color 0.2s;
  align-self: flex-start;
}

.back-btn-premium:hover {
  color: var(--text-primary-strong);
}

.routines-section {
  display: flex;
  flex-direction: column;
  gap: 14px;
  width: 100%;
}

.routines-section-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.routines-section-header h3 {
  margin: 0;
  font-size: 1.05rem;
  font-weight: 600;
  color: var(--text-primary-strong);
}

.add-routine-btn-premium {
  background: var(--border-strong);
  color: var(--text-primary-strong);
  padding: 8px 16px;
  border-radius: 20px;
  font-weight: 600;
  font-size: 0.88rem;
  transition: all 0.2s ease;
  white-space: nowrap;
}

.add-routine-btn-premium:hover {
  background: var(--border-stronger);
  transform: translateY(-1px);
}

.routine-card {
  background: var(--bg-surface);
  border-radius: 16px;
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.05);
  border: 1px solid var(--border-light);
  transition: box-shadow 0.2s ease, border-color 0.2s ease;
}

.routine-card:hover {
  box-shadow: 0 8px 24px var(--shadow-widget);
  border-color: var(--border-strong);
}

[data-theme="dark"] .routine-card:hover {
  border-color: var(--border-strong);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.6), 0 0 0 1px rgba(255, 255, 255, 0.08);
}

.routines-accordion {
  display: flex;
  flex-direction: column;
  gap: 12px;
  width: 100%;
}

.routines-empty-state {
  padding: 24px;
  text-align: center;
  color: var(--text-muted);
  background: var(--bg-surface);
  border-radius: 12px;
  border: 1px dashed var(--border-base);
}

.routines-empty-state p {
  margin: 0;
}

/* Smooth CSS Grid Accordion Transition */
@keyframes accordion-overflow-visible {
  0%, 99% {
    overflow: hidden;
  }
  100% {
    overflow: visible;
  }
}

.routine-card--accordion {
  overflow: hidden;
}

.routine-card--accordion.routine-card--expanded {
  animation: accordion-overflow-visible 0.24s forwards;
}

.routine-accordion-panel {
  display: grid;
  grid-template-rows: 0fr;
  opacity: 0;
  pointer-events: none;
  transition: grid-template-rows 0.22s ease, opacity 0.18s ease;
}

.routine-accordion-panel--open {
  grid-template-rows: 1fr;
  opacity: 1;
  pointer-events: auto;
}

.routine-accordion-panel__inner {
  min-height: 0;
  overflow: hidden;
}

.routine-accordion-panel--open > .routine-accordion-panel__inner {
  animation: accordion-overflow-visible 0.24s forwards;
}

.routine-card__header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 16px 20px;
  background: var(--bg-surface-hover);
  border-bottom: 1px solid var(--border-light);
  border-top-left-radius: 15px;
  border-top-right-radius: 15px;
}

.routine-card__header--accordion {
  cursor: pointer;
  user-select: none;
  background: transparent;
  transition: background-color 0.2s ease;
  border-bottom: none;
  border-radius: 15px;
}

.routine-card__header--accordion:hover {
  background: var(--bg-surface-hover);
}

.routine-card--expanded .routine-card__header--accordion {
  border-bottom: 1px solid var(--border-light);
  border-bottom-left-radius: 0;
  border-bottom-right-radius: 0;
  background: var(--bg-surface-hover);
}

.routine-card--expanded .routine-card__header--accordion:hover {
  background: var(--border-base);
}

.accordion-header__main {
  display: flex;
  flex-direction: column;
  gap: 8px;
  flex: 1;
  min-width: 0;
}

.accordion-header__title-group {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.accordion-chevron {
  width: 14px;
  height: 14px;
  color: var(--text-muted);
  transition: transform 0.2s cubic-bezier(0.4, 0, 0.2, 1);
  flex-shrink: 0;
  display: block;
}

.routine-card--expanded .routine-card__header--accordion .accordion-chevron,
.accordion-chevron--expanded {
  transform: rotate(90deg);
}

.routine-title {
  font-size: 1.05rem;
  font-weight: 600;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.accordion-header__meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  padding-left: 24px;
}

.routine-badge {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 0.78rem;
  font-weight: 500;
  padding: 3px 8px;
  border-radius: 6px;
  background: var(--bg-surface);
  color: var(--text-secondary);
  border: 1px solid var(--border-base);
}

.routine-badge--bus {
  color: #059669;
  border-color: rgba(16, 185, 129, 0.25);
  background: rgba(16, 185, 129, 0.08);
}

.routine-badge--car {
  color: #2563eb;
  border-color: rgba(59, 130, 246, 0.25);
  background: rgba(59, 130, 246, 0.08);
}

[data-theme="dark"] .routine-badge--bus {
  color: #34d399;
  border-color: rgba(16, 185, 129, 0.35);
  background: rgba(16, 185, 129, 0.15);
}

[data-theme="dark"] .routine-badge--car {
  color: #60a5fa;
  border-color: rgba(59, 130, 246, 0.35);
  background: rgba(59, 130, 246, 0.15);
}

.routine-name-input {
  width: 100%;
  max-width: 360px;
  padding: 9px 12px;
  font-size: 0.95rem;
  border-radius: 8px;
  border: 1px solid var(--border-base);
  background: var(--bg-surface);
  color: var(--text-primary);
  transition: border-color 0.15s ease;
  box-sizing: border-box;
}

.routine-name-input:focus {
  outline: none;
  border-color: var(--color-primary);
}

/* High-Contrast Segmented Controls (Global across Settings) */
.transport-segment {
  display: flex;
  align-items: stretch;
  width: 100%;
  background: var(--bg-surface-muted);
  border: 1px solid var(--border-base);
  border-radius: 10px;
  padding: 4px;
  gap: 4px;
  box-sizing: border-box;
}

[data-theme="dark"] .transport-segment {
  background: rgba(15, 23, 42, 0.65);
  border-color: var(--border-base);
}

.segment-btn {
  flex: 1;
  min-width: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  background: transparent;
  color: var(--text-secondary);
  border: 1px solid transparent;
  padding: 8px 12px;
  border-radius: 7px;
  font-size: 0.88rem;
  font-weight: 500;
  line-height: 1.2;
  transition: background-color 0.18s ease, color 0.18s ease, border-color 0.18s ease, box-shadow 0.18s ease;
  cursor: pointer;
}

.segment-btn:hover:not(.active) {
  color: var(--text-primary-strong);
  background: rgba(148, 163, 184, 0.14);
}

.segment-btn.active {
  background: var(--color-primary);
  color: #ffffff;
  border-color: var(--color-primary);
  font-weight: 600;
  box-shadow: 0 2px 6px rgba(59, 130, 246, 0.28);
}

[data-theme="dark"] .segment-btn.active {
  background: var(--color-primary);
  color: #0f172a;
  border-color: var(--color-primary);
  font-weight: 700;
  box-shadow: 0 2px 8px rgba(96, 165, 250, 0.34);
}

/* Integrated Transport Mode Comparison Buttons */
.segment-btn--mode {
  justify-content: space-between;
  padding: 9px 12px;
  gap: 8px;
}

.segment-btn__label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.segment-btn__meta {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 7px;
  border-radius: 999px;
  font-size: 0.76rem;
  font-weight: 600;
  background: rgba(148, 163, 184, 0.16);
  color: var(--text-secondary);
  flex-shrink: 0;
  line-height: 1.25;
}

.segment-btn__icon-wrap {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.segment-btn__duration--muted {
  opacity: 0.65;
}

.segment-btn__spinner {
  font-size: 0.74rem;
  color: var(--color-primary);
}

.segment-btn__bolt {
  font-size: 0.7rem;
}

/* Inactive Faster-Mode Highlight */
.segment-btn--bus.segment-btn--faster:not(.active) {
  border-color: rgba(16, 185, 129, 0.45);
  background: rgba(16, 185, 129, 0.08);
  color: #047857;
}

.segment-btn--car.segment-btn--faster:not(.active) {
  border-color: rgba(59, 130, 246, 0.45);
  background: rgba(59, 130, 246, 0.08);
  color: #1d4ed8;
}

[data-theme="dark"] .segment-btn--bus.segment-btn--faster:not(.active) {
  border-color: rgba(52, 211, 153, 0.45);
  background: rgba(16, 185, 129, 0.14);
  color: #34d399;
}

[data-theme="dark"] .segment-btn--car.segment-btn--faster:not(.active) {
  border-color: rgba(96, 165, 250, 0.45);
  background: rgba(59, 130, 246, 0.16);
  color: #60a5fa;
}

.segment-btn--bus:not(.active) .segment-btn__meta--faster {
  background: rgba(16, 185, 129, 0.18);
  color: #047857;
}

.segment-btn--car:not(.active) .segment-btn__meta--faster {
  background: rgba(59, 130, 246, 0.18);
  color: #1d4ed8;
}

[data-theme="dark"] .segment-btn--bus:not(.active) .segment-btn__meta--faster {
  background: rgba(16, 185, 129, 0.25);
  color: #6ee7b7;
}

[data-theme="dark"] .segment-btn--car:not(.active) .segment-btn__meta--faster {
  background: rgba(59, 130, 246, 0.25);
  color: #93c5fd;
}

/* Active Mode Colors */
.segment-btn--bus.active {
  background: #059669;
  border-color: #059669;
  color: #ffffff;
  box-shadow: 0 2px 8px rgba(5, 150, 105, 0.3);
}

[data-theme="dark"] .segment-btn--bus.active {
  background: #10b981;
  border-color: #10b981;
  color: #052e16;
  box-shadow: 0 2px 10px rgba(16, 185, 129, 0.32);
}

.segment-btn--car.active {
  background: #2563eb;
  border-color: #2563eb;
  color: #ffffff;
  box-shadow: 0 2px 8px rgba(37, 99, 235, 0.3);
}

[data-theme="dark"] .segment-btn--car.active {
  background: #3b82f6;
  border-color: #3b82f6;
  color: #ffffff;
  box-shadow: 0 2px 10px rgba(59, 130, 246, 0.34);
}

.segment-btn--mode.active .segment-btn__meta {
  background: rgba(255, 255, 255, 0.22);
  color: inherit;
}

.segment-btn--mode.active .segment-btn__spinner {
  color: inherit;
}

[data-theme="dark"] .segment-btn--bus.active .segment-btn__meta {
  background: rgba(5, 46, 22, 0.18);
  color: #052e16;
}

/* Routine Body & Sections */
.routine-card__body {
  padding: 20px;
  display: flex;
  flex-direction: column;
  gap: 18px;
}

.routine-card__section {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.routine-card__field {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}

.routine-arrival-row {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-top: 4px;
  width: 100%;
}

.routine-time-range {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-top: 4px;
}

.routine-time-range__sep {
  color: var(--text-muted);
  font-weight: 500;
}

.field-label {
  font-size: 0.82rem;
  font-weight: 600;
  color: var(--text-secondary);
  text-transform: uppercase;
  letter-spacing: 0.05em;
}

.field-label--subtle {
  text-transform: none;
  letter-spacing: normal;
  font-size: 0.85rem;
}

.helper-text {
  margin: 0;
  font-size: 0.82rem;
  color: var(--text-muted);
  line-height: 1.4;
}

.days-pill-container {
  display: flex;
  gap: 8px;
}

.day-pill {
  flex: 1;
  min-height: 36px;
  background: var(--border-light);
  color: var(--text-light);
  border: 1px solid transparent;
  padding: 8px 0;
  border-radius: 8px;
  font-size: 0.85rem;
  font-weight: 600;
  transition: all 0.2s ease;
  cursor: pointer;
}

.day-pill:hover:not(.day-pill--active) {
  background: var(--border-base);
  color: var(--text-primary);
}

.day-pill--active {
  background: var(--color-primary);
  color: #ffffff;
  box-shadow: 0 2px 4px rgba(59, 130, 246, 0.25);
}

[data-theme="dark"] .day-pill--active {
  color: #0f172a;
}

/* Collapsible Visibility Window & Alarms Disclosure */
.routine-advanced {
  border: 1px solid var(--border-base);
  border-radius: 12px;
  background: var(--bg-surface-hover);
}

.routine-advanced__toggle {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 14px;
  background: transparent;
  color: var(--text-primary-strong);
  border: none;
  border-radius: 12px;
  font-size: 0.88rem;
  font-weight: 600;
  text-align: left;
  cursor: pointer;
  transition: background-color 0.18s ease;
}

.routine-advanced__toggle:hover {
  background: rgba(148, 163, 184, 0.1);
}

.routine-advanced__label {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  color: var(--text-primary-strong);
}

.routine-advanced__label i {
  color: var(--color-primary);
  font-size: 0.85rem;
}

.routine-advanced__right {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  color: var(--text-muted);
  min-width: 0;
}

.routine-advanced__summary {
  font-size: 0.8rem;
  font-weight: 500;
  color: var(--text-secondary);
  white-space: nowrap;
}

.routine-advanced__content {
  padding: 4px 14px 14px;
  display: flex;
  flex-direction: column;
  gap: 16px;
  border-top: 1px solid var(--border-light);
}

/* Routine Footer Delete Row */
.routine-card__footer {
  display: flex;
  justify-content: flex-end;
  padding-top: 14px;
  border-top: 1px solid var(--border-light);
}

.delete-routine-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  background: var(--border-light);
  color: var(--text-secondary);
  border: 1px solid var(--border-base);
  border-radius: 8px;
  font-weight: 600;
  font-size: 0.86rem;
  padding: 7px 14px;
  cursor: pointer;
  transition: all 0.2s ease;
  white-space: nowrap;
}

.delete-routine-btn:hover {
  background: var(--color-error);
  color: #ffffff;
  border-color: var(--color-error);
}

.delete-routine-btn--footer {
  color: var(--color-error);
  background: transparent;
  border-color: rgba(239, 68, 68, 0.3);
}

.delete-routine-btn--footer:hover {
  background: var(--color-error);
  color: #ffffff;
  border-color: var(--color-error);
}

/* Alarms */
.alarms-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
}

.add-alarm-btn {
  background: var(--border-light);
  color: var(--text-primary-alt-2);
  padding: 5px 12px;
  font-size: 0.8rem;
  font-weight: 600;
  border-radius: 12px;
}

.add-alarm-btn:hover {
  background: var(--border-base);
}

.alarms-list {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.alarm-pill {
  display: flex;
  align-items: center;
  gap: 8px;
  background: var(--bg-surface);
  border: 1px solid var(--border-base);
  padding: 6px 12px;
  border-radius: 12px;
}

.alarms-empty {
  font-size: 0.88rem;
  color: var(--text-light);
  font-style: italic;
}

.alarm-toggle {
  position: relative;
  display: inline-block;
  width: 36px;
  height: 20px;
  flex-shrink: 0;
}

.alarm-toggle input {
  opacity: 0;
  width: 0;
  height: 0;
}

.alarm-toggle .slider {
  position: absolute;
  cursor: pointer;
  top: 0;
  left: 0;
  right: 0;
  bottom: 0;
  background-color: var(--border-strong);
  transition: 0.3s;
  border-radius: 20px;
}

.alarm-toggle .slider:before {
  position: absolute;
  content: "";
  height: 16px;
  width: 16px;
  left: 2px;
  bottom: 2px;
  background-color: #ffffff;
  transition: 0.3s;
  border-radius: 50%;
}

.alarm-toggle input:checked + .slider {
  background-color: var(--weather-dest-color);
}

.alarm-toggle input:checked + .slider:before {
  transform: translateX(16px);
}

.remove-alarm-btn {
  background: transparent;
  color: var(--color-error);
  font-size: 1rem;
  padding: 0 4px;
}

.remove-alarm-btn:hover {
  color: var(--color-error-dark);
}

/* Dashboard & Display Card */
.settings-card-body {
  padding: 18px 20px;
  display: flex;
  flex-direction: column;
}

.settings-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
}

.settings-row--divided {
  margin-top: 16px;
  padding-top: 16px;
  border-top: 1px solid var(--border-light);
}

.settings-row__info {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.settings-row__title {
  font-size: 0.95rem;
  font-weight: 600;
  color: var(--text-primary-strong);
  margin: 0;
}

.settings-control {
  width: 220px;
  flex-shrink: 0;
}

.settings-control--wide {
  width: 250px;
}

.settings-control--slider {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
}

.slider-value-label {
  font-size: 0.85rem;
  color: var(--color-primary);
  font-weight: 600;
}

.settings-theme-schedule {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  margin-top: 14px;
  padding-top: 14px;
  border-top: 1px dashed var(--border-base);
}

/* Display Wake & Brightness Card */
.presence-settings-card {
  margin-top: 14px;
}

.presence-card-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 14px;
  padding-bottom: 12px;
  border-bottom: 1px solid var(--border-light);
}

.presence-card-header__title {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 0.95rem;
  font-weight: 700;
  color: var(--text-primary-strong);
}

.presence-card-header__title i {
  color: var(--color-primary);
}

.presence-reset-btn {
  padding: 5px 10px;
  font-size: 0.78rem;
  font-weight: 600;
  border-radius: 8px;
  border: 1px solid var(--border-base);
  background: var(--bg-surface-muted);
  color: var(--text-secondary);
  cursor: pointer;
  transition: background-color 0.15s ease, color 0.15s ease;
}

.presence-reset-btn:hover {
  color: var(--text-primary-strong);
  background: var(--border-base);
}

.presence-controls-group--muted {
  opacity: 0.55;
}

.presence-row--chips {
  align-items: center;
}

.presence-chips-group {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
  flex-shrink: 0;
}

.presence-chips-group--roi {
  justify-content: flex-start;
}

.presence-chip {
  padding: 6px 12px;
  font-size: 0.8rem;
  font-weight: 600;
  line-height: 1.25;
  border-radius: 9px;
  border: 1px solid var(--border-base);
  background: var(--bg-surface-muted);
  color: var(--text-secondary);
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 0.15s ease, color 0.15s ease, border-color 0.15s ease, box-shadow 0.15s ease;
}

.presence-chip:hover:not(.presence-chip--active):not(.presence-chip--static) {
  color: var(--text-primary-strong);
  background: var(--bg-surface-hover);
  border-color: var(--border-strong);
}

.presence-chip--active {
  background: var(--color-primary);
  color: #ffffff;
  border-color: var(--color-primary);
  box-shadow: 0 2px 6px rgba(59, 130, 246, 0.25);
}

[data-theme="dark"] .presence-chip--active {
  background: var(--color-primary);
  color: #0f172a;
  border-color: var(--color-primary);
  font-weight: 700;
  box-shadow: 0 2px 8px rgba(96, 165, 250, 0.3);
}

.presence-chip--custom {
  background: var(--bg-primary-light);
  color: var(--color-primary);
  border-color: var(--color-primary);
  font-variant-numeric: tabular-nums;
}

.presence-chip--static {
  cursor: default;
}

.presence-brightness-section {
  display: flex;
  flex-direction: column;
}

.presence-drawers {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin-top: 18px;
  padding-top: 16px;
  border-top: 1px solid var(--border-light);
}

.presence-drawer {
  border: 1px solid var(--border-base);
  border-radius: 12px;
  background: var(--bg-surface-hover);
  overflow: hidden;
}

.presence-drawer__header {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 14px;
  background: transparent;
  color: var(--text-primary-strong);
  border: none;
  font-size: 0.88rem;
  font-weight: 600;
  text-align: left;
  cursor: pointer;
  transition: background-color 0.16s ease;
}

.presence-drawer__header:hover {
  background: rgba(148, 163, 184, 0.1);
}

.presence-drawer__title {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  color: var(--text-primary-strong);
}

.presence-drawer__title i {
  color: var(--color-primary);
  font-size: 0.85rem;
  flex-shrink: 0;
}

.presence-drawer__meta {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  flex-shrink: 0;
  min-width: 0;
}

.presence-drawer__badge {
  display: inline-flex;
  align-items: center;
  padding: 3px 9px;
  border-radius: 999px;
  border: 1px solid var(--border-base);
  background: var(--bg-surface);
  color: var(--text-secondary);
  font-size: 0.76rem;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.presence-drawer__chevron {
  font-size: 0.78rem;
  color: var(--text-muted);
  transition: transform 0.2s ease;
  flex-shrink: 0;
}

.presence-drawer__chevron--open {
  transform: rotate(180deg);
}

.presence-drawer__content {
  padding: 14px;
  border-top: 1px solid var(--border-light);
  background: var(--bg-surface);
}

.presence-roi-section {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.presence-roi-layout {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 18px;
  flex-wrap: wrap;
}

.presence-roi-sliders {
  flex: 1;
  min-width: 220px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.presence-roi-slider-row {
  display: grid;
  grid-template-columns: 108px 1fr 42px;
  align-items: center;
  gap: 10px;
}

.presence-roi-label {
  font-size: 0.84rem;
  font-weight: 600;
  color: var(--text-secondary);
}

.presence-roi-val {
  text-align: right;
  font-variant-numeric: tabular-nums;
}

.presence-roi-preview-wrap {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.presence-roi-grid {
  position: relative;
  width: 112px;
  height: 112px;
  border-radius: 8px;
  border: 1px solid var(--border-base);
  background-color: var(--bg-surface-muted);
  background-image:
    linear-gradient(to right, rgba(148, 163, 184, 0.22) 1px, transparent 1px),
    linear-gradient(to bottom, rgba(148, 163, 184, 0.22) 1px, transparent 1px);
  background-size: 7px 7px;
  overflow: hidden;
}

.presence-roi-box {
  position: absolute;
  box-sizing: border-box;
  background: rgba(59, 130, 246, 0.24);
  border: 2px solid var(--color-primary);
  border-radius: 2px;
}

.presence-roi-center {
  position: absolute;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--color-primary);
  transform: translate(-50%, -50%);
}

.presence-roi-caption {
  font-size: 0.76rem;
  font-weight: 600;
  color: var(--text-muted);
  font-variant-numeric: tabular-nums;
}

@media (max-width: 640px) {
  .presence-chips-group {
    justify-content: flex-start;
    width: 100%;
  }

  .presence-drawer__header {
    flex-wrap: wrap;
    gap: 8px;
    padding: 11px 12px;
  }

  .presence-drawer__meta {
    width: 100%;
    justify-content: space-between;
  }

  .presence-drawer__badge {
    white-space: normal;
  }

  .presence-drawer__content {
    padding: 12px;
  }
}

/* Consolidated System Card */
.system-card {
  overflow: hidden;
}

.system-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 16px 20px;
}

.system-row--divided {
  border-top: 1px solid var(--border-light);
}

.system-row--nav {
  cursor: pointer;
  user-select: none;
  transition: background-color 0.2s ease;
}

.system-row--nav:hover {
  background: var(--bg-surface-hover);
}

.system-row--nav:focus-visible {
  outline: 2px solid var(--color-primary);
  outline-offset: -2px;
}

.system-row__lead {
  display: flex;
  align-items: center;
  gap: 14px;
  min-width: 0;
  flex: 1;
}

.system-row__trail {
  display: flex;
  align-items: center;
  gap: 8px;
  color: var(--text-muted);
  flex-shrink: 0;
}

.nav-icon-badge {
  width: 42px;
  height: 42px;
  border-radius: 12px;
  background: var(--bg-primary-light);
  color: var(--color-primary);
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 1.15rem;
  flex-shrink: 0;
  transition: transform 0.2s ease;
}

.system-row--nav:hover .nav-icon-badge {
  transform: scale(1.05);
}

.nav-card-title {
  font-weight: 600;
  font-size: 0.96rem;
  color: var(--text-primary-strong);
}

.nav-card-action {
  font-size: 0.86rem;
  font-weight: 600;
  color: var(--color-primary);
}

/* Hardware Sub-View */
.hardware-card-body {
  gap: 12px;
}

.hardware-intro {
  margin-bottom: 4px;
}

.hardware-subheader {
  margin-top: 12px;
}

.hardware-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.hardware-row--divided {
  padding-top: 12px;
  border-top: 1px solid var(--border-light);
}

.hardware-row__info {
  flex: 1;
  min-width: 0;
}

.hardware-row__title {
  font-size: 0.92rem;
  font-weight: 600;
  color: var(--text-primary-strong);
  margin: 0;
  display: flex;
  align-items: center;
  gap: 8px;
}

.hardware-row__icon {
  color: var(--color-primary);
  width: 16px;
  text-align: center;
  flex-shrink: 0;
}

.hardware-row__desc {
  margin: 2px 0 0 24px;
}

.hardware-row__desc--slot {
  margin-left: 54px;
}

.hardware-row__actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.hardware-action-btn {
  padding: 6px 10px;
  font-size: 0.8rem;
  font-weight: 600;
  background: var(--bg-surface-muted);
  color: var(--text-secondary);
  border: 1px solid var(--border-base);
  border-radius: 8px;
  transition: background-color 0.15s ease, color 0.15s ease;
}

.hardware-action-btn:hover:not(:disabled) {
  background: var(--border-base);
  color: var(--text-primary-strong);
}

.hardware-key-btn {
  min-width: 140px;
  text-align: center;
  font-weight: 700;
  letter-spacing: 0.01em;
}

.hardware-key-btn--learning {
  background: var(--color-primary);
  color: #ffffff;
}

.hardware-slot-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  border-radius: 999px;
  background: var(--bg-primary-light);
  color: var(--color-primary);
  font-size: 0.78rem;
  font-weight: 800;
  flex-shrink: 0;
}

.settings-status {
  color: var(--color-primary);
  font-size: 0.9rem;
  margin: 0;
}

/* Mobile Responsive Layout (<= 640px) */
@media (max-width: 640px) {
  .settings-page {
    padding: 16px 12px 36px;
  }

  .settings-left {
    gap: 20px;
  }

  .settings-page-header h2 {
    font-size: 1.55rem;
  }

  .ios-toast {
    top: 16px;
    max-width: calc(100vw - 24px);
    padding: 10px 16px;
    border-radius: 16px;
  }

  .ios-toast-text {
    font-size: 0.86rem;
  }

  .settings-card-body {
    padding: 16px 14px;
  }

  .settings-row {
    flex-direction: column;
    align-items: stretch;
    gap: 10px;
  }

  .settings-control,
  .settings-control--wide,
  .settings-control--slider {
    width: 100%;
  }

  .settings-theme-schedule {
    flex-direction: column;
    align-items: stretch;
    gap: 12px;
  }

  .routine-card__header--accordion {
    padding: 14px;
  }

  .accordion-header__meta {
    padding-left: 0;
    gap: 6px;
  }

  .routine-card__body {
    padding: 16px 14px;
    gap: 16px;
  }

  .routine-name-input {
    max-width: 100%;
  }

  .transport-segment--mode {
    flex-direction: column;
  }

  .segment-btn {
    padding: 9px 10px;
    font-size: 0.85rem;
  }

  .days-pill-container {
    gap: 5px;
  }

  .day-pill {
    min-height: 40px;
    font-size: 0.82rem;
    padding: 8px 0;
  }

  .routine-arrival-row {
    flex-wrap: wrap;
    gap: 10px;
  }

  .auto-configure-btn {
    flex: 1;
    min-height: 40px;
  }

  .routine-time-range {
    flex-wrap: wrap;
    gap: 8px;
  }

  .routine-advanced__toggle {
    padding: 11px 12px;
    flex-wrap: wrap;
    gap: 6px;
  }

  .routine-advanced__content {
    padding: 4px 12px 12px;
  }

  .routine-card__footer {
    justify-content: stretch;
  }

  .delete-routine-btn--footer {
    width: 100%;
    min-height: 40px;
  }

  .system-row {
    padding: 14px;
    gap: 12px;
  }

  .system-row--account {
    flex-wrap: wrap;
  }

  .nav-card-action {
    display: none;
  }

  .hardware-row {
    flex-direction: column;
    align-items: stretch;
    gap: 10px;
  }

  .hardware-row__desc,
  .hardware-row__desc--slot {
    margin-left: 0;
  }

  .hardware-row__actions {
    width: 100%;
    justify-content: flex-end;
    flex-wrap: wrap;
  }

  .hardware-key-btn {
    min-width: 124px;
  }
}
</style>
