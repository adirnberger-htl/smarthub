import { computed } from 'vue'
import { useState } from '#app'
import {
  useSmarthubApi,
  type SmartDeviceDTO,
  type DeviceCommandDTO,
  type KnxEnvironmentDTO,
} from './use-smarthub-api'
import {
  computeBlindStepCount,
  computeExtremeFinishNudge,
  createBlindButtonController,
  DEFAULT_LIGHT_KNOB_SLOTS,
  normalizeKnobSlotOrder,
  type BlindButtonController,
  type LightKnobSlot,
} from '../utils/blind-button-controller'

export type OsdKnobSlot = LightKnobSlot
export type OsdDisplaySlot = LightKnobSlot | 'blind_angle'

export type OsdMode = 'IDLE' | 'TOAST' | OsdDisplaySlot

export type OsdHardwareAction =
  | 'btn1_main_light'
  | 'btn2_blinds_up'
  | 'btn3_blinds_down'
  | 'btn4_desk_light'
  | 'btn5_led_strips'
  | 'btn6_light_memory'
  | 'knob_press'
  | 'knob_cw'
  | 'knob_ccw'

export type OsdKeymap = Record<OsdHardwareAction, string>

export interface SavedLightScene {
  'ceiling-light': { on: boolean }
  'desk-light': { on: boolean; brightness: number }
  'room-leds': { on: boolean; brightness: number; rgb: string }
  savedAt: string
}

export const OSD_KEYMAP_STORAGE_KEY = 'smarthub_osd_keymap_v2'
export const OSD_SLOT_ORDER_STORAGE_KEY = 'smarthub_osd_slot_order'
export const OSD_LIGHT_SCENE_STORAGE_KEY = 'smarthub_osd_light_scene'

export const DEFAULT_OSD_KEYMAP: OsdKeymap = {
  btn1_main_light: 'Digit1',
  btn2_blinds_up: 'Digit2',
  btn3_blinds_down: 'Digit3',
  btn4_desk_light: 'Digit4',
  btn5_led_strips: 'Digit5',
  btn6_light_memory: 'Digit6',
  knob_press: 'Enter',
  knob_cw: 'ArrowRight',
  knob_ccw: 'ArrowLeft',
}

export const DEFAULT_KNOB_SLOT_ORDER: OsdKnobSlot[] = [...DEFAULT_LIGHT_KNOB_SLOTS]

export const KNOB_SLOT_METADATA: Record<
  OsdDisplaySlot,
  {
    slot: OsdDisplaySlot
    shortLabel: string
    label: string
    description: string
    icon: string
    deviceId: string
  }
> = {
  blind_angle: {
    slot: 'blind_angle',
    shortLabel: 'TILT',
    label: 'Blind Slat Angle',
    description: 'Live side cross-section updated by Buttons 2 & 3 (short press = 1 step / stop)',
    icon: 'fa-solid fa-bars-staggered',
    deviceId: 'blinds-all',
  },
  desk_brightness: {
    slot: 'desk_brightness',
    shortLabel: 'DESK',
    label: 'Desk Light Brightness',
    description: 'Dim Schreibtischlicht Arthur from 0% to 100%',
    icon: 'fa-solid fa-lamp',
    deviceId: 'desk-light',
  },
  led_rgb: {
    slot: 'led_rgb',
    shortLabel: 'RGB',
    label: 'LED Strip Color (RGB)',
    description: 'Rotate through 360° RGB color spectrum for all LED strips',
    icon: 'fa-solid fa-palette',
    deviceId: 'room-leds',
  },
  led_brightness: {
    slot: 'led_brightness',
    shortLabel: 'LED %',
    label: 'LED Strip Brightness',
    description: 'Dim LED Strip KZ West from 0% to 100%',
    icon: 'fa-solid fa-sun',
    deviceId: 'room-leds',
  },
}

export const OSD_ACTION_METADATA: Array<{
  action: OsdHardwareAction
  label: string
  description: string
  icon: string
}> = [
  {
    action: 'btn1_main_light',
    label: 'Button 1 — Main Light',
    description: 'Instant ON/OFF toggle for ceiling light (Deckenlicht KZ West)',
    icon: 'fa-solid fa-lightbulb',
  },
  {
    action: 'btn2_blinds_up',
    label: 'Button 2 — Blinds Up / Step Up',
    description: 'Short press: 1 slat step UP (or stop moving blinds) • Hold 0.4s: Move all blinds UP',
    icon: 'fa-solid fa-angles-up',
  },
  {
    action: 'btn3_blinds_down',
    label: 'Button 3 — Blinds Down / Step Down',
    description: 'Short press: 1 slat step DOWN (or stop moving blinds) • Hold 0.4s: Move all blinds DOWN',
    icon: 'fa-solid fa-angles-down',
  },
  {
    action: 'btn4_desk_light',
    label: 'Button 4 — Desk Light',
    description: 'Instant ON/OFF toggle for Schreibtischlicht Arthur (turn knob while ON to dim)',
    icon: 'fa-solid fa-lamp',
  },
  {
    action: 'btn5_led_strips',
    label: 'Button 5 — LED Strips',
    description: 'Instant ON/OFF toggle for LED Strip KZ West (turn knob while ON for RGB/Brightness)',
    icon: 'fa-solid fa-wand-magic-sparkles',
  },
  {
    action: 'btn6_light_memory',
    label: 'Button 6 — Light Scene Memory',
    description: 'If any light is ON: saves all light states & switches all OFF • If all OFF: restores saved scene',
    icon: 'fa-solid fa-bookmark',
  },
  {
    action: 'knob_press',
    label: 'Rotary Knob — Click (Cycle Lights)',
    description: 'Press 1–3 times to step through the 3 ordered light slots; 4th press closes HUD',
    icon: 'fa-solid fa-circle-dot',
  },
  {
    action: 'knob_cw',
    label: 'Rotary Knob — Clockwise (+)',
    description: 'Increase active light slot parameter (desk brightness, LED hue, or LED brightness)',
    icon: 'fa-solid fa-rotate-right',
  },
  {
    action: 'knob_ccw',
    label: 'Rotary Knob — Counter-Clockwise (−)',
    description: 'Decrease active light slot parameter (desk brightness, LED hue, or LED brightness)',
    icon: 'fa-solid fa-rotate-left',
  },
]

const ALT_DEFAULT_KEY_TO_ACTION: Record<string, OsdHardwareAction> = {
  F13: 'btn1_main_light',
  F14: 'btn2_blinds_up',
  F15: 'btn3_blinds_down',
  F16: 'btn4_desk_light',
  F17: 'btn5_led_strips',
  F18: 'btn6_light_memory',
  F19: 'knob_press',
  Space: 'knob_press',
  AudioVolumeUp: 'knob_cw',
  AudioVolumeDown: 'knob_ccw',
}

export function hslToHex(h: number, s = 100, l = 50): string {
  const normH = ((h % 360) + 360) % 360
  const sFrac = s / 100
  const lFrac = l / 100
  const c = (1 - Math.abs(2 * lFrac - 1)) * sFrac
  const x = c * (1 - Math.abs(((normH / 60) % 2) - 1))
  const m = lFrac - c / 2
  let rPrime = 0
  let gPrime = 0
  let bPrime = 0

  if (normH < 60) {
    rPrime = c
    gPrime = x
  } else if (normH < 120) {
    rPrime = x
    gPrime = c
  } else if (normH < 180) {
    gPrime = c
    bPrime = x
  } else if (normH < 240) {
    gPrime = x
    bPrime = c
  } else if (normH < 300) {
    rPrime = x
    bPrime = c
  } else {
    rPrime = c
    bPrime = x
  }

  const toHex = (n: number) =>
    Math.round((n + m) * 255)
      .toString(16)
      .padStart(2, '0')
  return `#${toHex(rPrime)}${toHex(gPrime)}${toHex(bPrime)}`
}

export function hexToHue(hex: string): number {
  const clean = hex.replace('#', '')
  if (clean.length !== 6) return 144
  const r = parseInt(clean.slice(0, 2), 16) / 255
  const g = parseInt(clean.slice(2, 4), 16) / 255
  const b = parseInt(clean.slice(4, 6), 16) / 255
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const d = max - min
  if (d === 0) return 0
  let h = 0
  if (max === r) {
    h = ((g - b) / d) % 6
  } else if (max === g) {
    h = (b - r) / d + 2
  } else {
    h = (r - g) / d + 4
  }
  return Math.round((h * 60 + 360) % 360)
}

export interface SceneMemoryChip {
  id: string
  label: string
  statusText: string
  active: boolean
  color?: string
}

interface OsdState {
  devices: Record<string, SmartDeviceDTO>
  environment: KnxEnvironmentDTO
  mode: OsdMode
  visible: boolean
  activeDeviceId: string | null
  slotOrder: OsdKnobSlot[]
  activeSlotIndex: number
  toastTitle: string
  toastSubtitle: string
  toastIcon: string
  toastKind: 'device' | 'scene_saved' | 'scene_restored'
  sceneChips: SceneMemoryChip[]
  savedLightScene: SavedLightScene
  ledHue: number
  ledHex: string
  ledBrightness: number
  deskBrightness: number
  blindAngle: number
  blindTargetAngle: number
  blindSyncPulse: number
  blindPressDir: 'up' | 'down' | null
  timerRevision: number
  isCountingDown: boolean
  isStandalone: boolean
  standaloneStep: number
  learningAction: OsdHardwareAction | null
  keymap: OsdKeymap
  sseConnected: boolean
}

let hideTimer: ReturnType<typeof setTimeout> | null = null
let idleDebounceTimer: ReturnType<typeof setTimeout> | null = null
let eventSource: EventSource | null = null
let reconnectTimer: ReturnType<typeof setTimeout> | null = null
let listenerAttached = false

let blindButtonController: BlindButtonController | null = null
let blindReconcileTimer: ReturnType<typeof setTimeout> | null = null
let blindAwaitingReconcile = false
let blindExtremeRetries = 0
let blindExtremeNudgeInFlight = false
// Set by destroyDeviceOsd so late async callbacks (nudge .finally, POST replies) stay inert until re-init
let osdDestroyed = false
const BLIND_RECONCILE_AFTER_SSE_MS = 750
const BLIND_RECONCILE_FALLBACK_MS = 1400

const KNOB_THROTTLE_MS = 120
const knobThrottleState = new Map<
  string,
  {
    timer: ReturnType<typeof setTimeout> | null
    lastSentAt: number
    pendingCmd: DeviceCommandDTO | null
  }
>()
const lastLightDispatchAt = new Map<string, number>()
const LIGHT_SETTLE_GUARD_MS = 650

const pendingSseDevices = new Map<string, SmartDeviceDTO>()
let pendingSseEnv: KnxEnvironmentDTO | null = null
let sseFlushRafId: number | null = null

export function useDeviceOsd() {
  const api = useSmarthubApi()

  const state = useState<OsdState>('smarthub-device-osd', () => ({
    devices: {
      'ceiling-light': {
        id: 'ceiling-light',
        name: 'Deckenlicht KZ West',
        room: 'KZ West',
        category: 'light',
        capabilities: ['switch'],
        state: { on: false, updatedAt: null },
      },
      'desk-light': {
        id: 'desk-light',
        name: 'Schreibtischlicht Arthur',
        room: 'KZ West',
        category: 'light',
        capabilities: ['switch', 'brightness'],
        state: { on: false, brightness: 75, updatedAt: null },
      },
      'room-leds': {
        id: 'room-leds',
        name: 'LED Strip KZ West',
        room: 'KZ West',
        category: 'light',
        capabilities: ['switch', 'brightness', 'rgb'],
        state: { on: false, brightness: 100, rgb: '#00ff66', updatedAt: null },
      },
      outlet: {
        id: 'outlet',
        name: 'Steckdose KZ West',
        room: 'KZ West',
        category: 'outlet',
        capabilities: ['switch'],
        state: { on: false, updatedAt: null },
      },
      'blind-west': {
        id: 'blind-west',
        name: 'Jalousie West',
        room: 'KZ West',
        category: 'blind',
        capabilities: ['blind_move', 'blind_angle'],
        state: { lastAction: null, slatAngle: 0, updatedAt: null },
      },
      'blind-south': {
        id: 'blind-south',
        name: 'Jalousie Süd',
        room: 'KZ West',
        category: 'blind',
        capabilities: ['blind_move', 'blind_angle'],
        state: { lastAction: null, slatAngle: 0, updatedAt: null },
      },
      'blinds-all': {
        id: 'blinds-all',
        name: 'Alle Jalousien KZ West',
        room: 'KZ West',
        category: 'blind',
        capabilities: ['blind_move', 'blind_angle'],
        state: { lastAction: null, slatAngle: 0, updatedAt: null },
      },
    },
    environment: {
      sunElevation: 28,
      sunAzimuth: 235,
      luxWest: 22400,
      luxSouth: 18500,
      luxMax: 26000,
      outdoorTemp: 16.5,
      raining: false,
      solarRadiation: 380,
      source: 'fallback',
      updatedAt: null,
    },
    mode: 'IDLE',
    visible: false,
    activeDeviceId: null,
    slotOrder: [...DEFAULT_KNOB_SLOT_ORDER],
    activeSlotIndex: 0,
    toastTitle: '',
    toastSubtitle: '',
    toastIcon: 'fa-solid fa-bolt',
    toastKind: 'device',
    sceneChips: [],
    savedLightScene: {
      'ceiling-light': { on: true },
      'desk-light': { on: true, brightness: 75 },
      'room-leds': { on: true, brightness: 100, rgb: '#00ff66' },
      savedAt: '',
    },
    ledHue: 144,
    ledHex: '#00ff66',
    ledBrightness: 100,
    deskBrightness: 75,
    blindAngle: 0,
    blindTargetAngle: 0,
    blindSyncPulse: 0,
    blindPressDir: null,
    timerRevision: 0,
    isCountingDown: false,
    isStandalone: false,
    standaloneStep: 0,
    learningAction: null,
    keymap: { ...DEFAULT_OSD_KEYMAP },
    sseConnected: false,
  }))

  function loadPersistedPreferences() {
    if (!import.meta.client) return
    try {
      const rawKeymap = localStorage.getItem(OSD_KEYMAP_STORAGE_KEY)
      if (rawKeymap) {
        const parsed = JSON.parse(rawKeymap)
        if (parsed && typeof parsed === 'object') {
          const nextMap: OsdKeymap = { ...DEFAULT_OSD_KEYMAP }
          for (const key of Object.keys(DEFAULT_OSD_KEYMAP) as OsdHardwareAction[]) {
            if (typeof parsed[key] === 'string' && parsed[key].length > 0) {
              nextMap[key] = parsed[key]
            }
          }
          state.value.keymap = nextMap
        }
      }

      const rawSlots = localStorage.getItem(OSD_SLOT_ORDER_STORAGE_KEY)
      if (rawSlots) {
        const parsedSlots = JSON.parse(rawSlots)
        state.value.slotOrder = normalizeKnobSlotOrder(parsedSlots)
      }

      const rawScene = localStorage.getItem(OSD_LIGHT_SCENE_STORAGE_KEY)
      if (rawScene) {
        const parsedScene = JSON.parse(rawScene) as SavedLightScene
        if (parsedScene && typeof parsedScene === 'object' && parsedScene['ceiling-light']) {
          state.value.savedLightScene = parsedScene
        }
      }
    } catch {
      // Ignore storage errors
    }
  }

  function saveKeymapToStorage() {
    if (!import.meta.client) return
    try {
      localStorage.setItem(OSD_KEYMAP_STORAGE_KEY, JSON.stringify(state.value.keymap))
    } catch {
      // Ignore storage errors
    }
  }

  function saveSlotOrderToStorage() {
    if (!import.meta.client) return
    try {
      localStorage.setItem(OSD_SLOT_ORDER_STORAGE_KEY, JSON.stringify(state.value.slotOrder))
    } catch {
      // Ignore storage errors
    }
  }

  function saveLightSceneToStorage() {
    if (!import.meta.client) return
    try {
      localStorage.setItem(
        OSD_LIGHT_SCENE_STORAGE_KEY,
        JSON.stringify(state.value.savedLightScene)
      )
    } catch {
      // Ignore storage errors
    }
  }

  function setKeyBinding(action: OsdHardwareAction, keyCode: string) {
    state.value.keymap = {
      ...state.value.keymap,
      [action]: keyCode,
    }
    saveKeymapToStorage()
  }

  function resetKeymapToDefaults() {
    state.value.keymap = { ...DEFAULT_OSD_KEYMAP }
    state.value.slotOrder = [...DEFAULT_KNOB_SLOT_ORDER]
    saveKeymapToStorage()
    saveSlotOrderToStorage()
  }

  function moveKnobSlot(index: number, direction: -1 | 1) {
    const targetIdx = index + direction
    const current = [...state.value.slotOrder]
    if (index < 0 || index >= current.length || targetIdx < 0 || targetIdx >= current.length) {
      return
    }
    const temp = current[index]!
    current[index] = current[targetIdx]!
    current[targetIdx] = temp
    state.value.slotOrder = current
    saveSlotOrderToStorage()
  }

  function startLearningKey(action: OsdHardwareAction) {
    state.value.learningAction = action
  }

  function cancelLearningKey() {
    state.value.learningAction = null
  }

  function applyDeviceSnapshot(list: SmartDeviceDTO[]) {
    for (const dev of list) {
      applySingleDeviceState(dev)
    }
  }

  function applySingleDeviceState(dev: SmartDeviceDTO) {
    if (osdDestroyed) return
    const throttleEntry = knobThrottleState.get(dev.id)
    const lightSettling =
      Boolean(throttleEntry?.pendingCmd || throttleEntry?.timer) ||
      Date.now() - (lastLightDispatchAt.get(dev.id) ?? 0) < LIGHT_SETTLE_GUARD_MS

    const existing = state.value.devices[dev.id]
    if (lightSettling && existing && (dev.id === 'room-leds' || dev.id === 'desk-light')) {
      // Out-of-order replies during rapid knob turns must not clobber optimistic light values
      const optimistic: Partial<SmartDeviceDTO['state']> = {}
      if (existing.state.on !== undefined) optimistic.on = existing.state.on
      if (existing.state.brightness !== undefined) optimistic.brightness = existing.state.brightness
      if (existing.state.rgb !== undefined) optimistic.rgb = existing.state.rgb
      state.value.devices[dev.id] = { ...dev, state: { ...dev.state, ...optimistic } }
    } else {
      state.value.devices[dev.id] = dev
    }

    if (dev.id === 'room-leds') {
      if (!lightSettling) {
        if (dev.state.rgb) {
          state.value.ledHex = dev.state.rgb
          state.value.ledHue = hexToHue(dev.state.rgb)
        }
        if (dev.state.brightness !== undefined) {
          state.value.ledBrightness = dev.state.brightness
        }
      }
    } else if (dev.id === 'desk-light') {
      if (!lightSettling && dev.state.brightness !== undefined) {
        state.value.deskBrightness = dev.state.brightness
      }
    } else if (dev.id === 'blinds-all') {
      if (dev.state.slatAngle !== undefined) {
        const realAngle = dev.state.slatAngle
        state.value.blindAngle = realAngle
        if (blindButtonController?.isBusy() || blindExtremeNudgeInFlight) {
          // Keep target pin steady while leading, queued, or extreme-finish pulses are still running
          return
        }
        if (!blindAwaitingReconcile) {
          state.value.blindTargetAngle = realAngle
        } else {
          // Debounce reconcile on every incoming 0/1/71 update so the transition plays only after movement stops
          scheduleBlindTargetReconcile(BLIND_RECONCILE_AFTER_SSE_MS)
        }
      }
    }
  }

  function clearBlindReconcileTimer() {
    if (blindReconcileTimer) {
      clearTimeout(blindReconcileTimer)
      blindReconcileTimer = null
    }
  }

  function scheduleBlindTargetReconcile(delayMs: number) {
    clearBlindReconcileTimer()
    blindReconcileTimer = setTimeout(() => {
      blindReconcileTimer = null
      if (blindButtonController?.isBusy() || blindExtremeNudgeInFlight) {
        return
      }
      // Guarantee reaching 0° or 90° when user targeted an extreme and backlash left a small gap
      const extremeNudge = computeExtremeFinishNudge(
        state.value.blindTargetAngle,
        state.value.blindAngle,
        blindExtremeRetries
      )
      if (extremeNudge) {
        blindExtremeRetries += 1
        blindExtremeNudgeInFlight = true
        const blindAction = extremeNudge.direction === 'up' ? 'stepUp' : 'stepDown'
        api
          .sendDeviceCommand('blinds-all', { blindAction, steps: extremeNudge.steps })
          .catch(() => {})
          .finally(() => {
            blindExtremeNudgeInFlight = false
            if (osdDestroyed) return
            if (blindAwaitingReconcile && !blindButtonController?.isBusy()) {
              scheduleBlindTargetReconcile(BLIND_RECONCILE_FALLBACK_MS)
            }
          })
        return
      }

      blindAwaitingReconcile = false
      blindExtremeRetries = 0
      if (state.value.blindTargetAngle !== state.value.blindAngle) {
        state.value.blindTargetAngle = state.value.blindAngle
        state.value.blindSyncPulse += 1
      }
      if (state.value.visible && state.value.mode === 'blind_angle') {
        resetAutoHideTimer(1000, 2000)
      }
    }, delayMs)
  }

  function pauseAutoHideTimer() {
    if (hideTimer) {
      clearTimeout(hideTimer)
      hideTimer = null
    }
    if (idleDebounceTimer) {
      clearTimeout(idleDebounceTimer)
      idleDebounceTimer = null
    }
    state.value.isCountingDown = false
  }

  function getBlindButtonController(): BlindButtonController {
    if (!blindButtonController) {
      blindButtonController = createBlindButtonController({
        onPressStart: (direction) => {
          state.value.blindPressDir = direction
        },
        onPressEnd: () => {
          state.value.blindPressDir = null
        },
        onTapPreview: (direction) => {
          previewBlindStep(direction)
        },
        onShortPress: (direction, steps) => {
          flushPendingKnobCommands()
          return dispatchBlindSteps(direction, steps)
        },
        onQueueSettled: () => {
          if (blindAwaitingReconcile) {
            scheduleBlindTargetReconcile(BLIND_RECONCILE_FALLBACK_MS)
          }
        },
        onLongPress: (direction) => {
          flushPendingKnobCommands()
          executeBlindMove(direction)
        },
      })
    }
    return blindButtonController
  }

  function applyEnvironmentState(env: KnxEnvironmentDTO) {
    if (!env || typeof env !== 'object') return
    const cur = state.value.environment
    if (
      cur.sunElevation === env.sunElevation &&
      cur.sunAzimuth === env.sunAzimuth &&
      cur.luxWest === env.luxWest &&
      cur.luxSouth === env.luxSouth &&
      cur.luxMax === env.luxMax &&
      cur.outdoorTemp === env.outdoorTemp &&
      cur.raining === env.raining &&
      cur.solarRadiation === env.solarRadiation &&
      cur.source === env.source
    ) {
      return
    }
    state.value.environment = {
      ...cur,
      ...env,
    }
  }

  function scheduleSseFlush() {
    if (sseFlushRafId !== null) return
    if (typeof requestAnimationFrame === 'undefined') {
      flushPendingSseUpdates()
      return
    }
    sseFlushRafId = requestAnimationFrame(() => {
      sseFlushRafId = null
      flushPendingSseUpdates()
    })
  }

  function flushPendingSseUpdates() {
    if (pendingSseDevices.size > 0) {
      const devicesToApply = Array.from(pendingSseDevices.values())
      pendingSseDevices.clear()
      for (const dev of devicesToApply) {
        applySingleDeviceState(dev)
      }
    }
    if (pendingSseEnv) {
      const env = pendingSseEnv
      pendingSseEnv = null
      applyEnvironmentState(env)
    }
  }

  function resetAutoHideTimer(idleWaitMs = 1300, countdownMs = 2400) {
    pauseAutoHideTimer()
    state.value.visible = true

    // Smooth idle countdown: bar stays full while actively clicking/turning.
    // Countdown only begins after user ceases input for `idleWaitMs`.
    idleDebounceTimer = setTimeout(() => {
      state.value.isCountingDown = true
      state.value.timerRevision += 1
      hideTimer = setTimeout(() => {
        flushPendingKnobCommands()
        state.value.visible = false
        state.value.mode = 'IDLE'
        state.value.activeDeviceId = null
        state.value.isCountingDown = false
        state.value.isStandalone = false
        state.value.standaloneStep = 0
      }, countdownMs)
    }, idleWaitMs)
  }

  function flushPendingKnobCommands() {
    blindButtonController?.flushBufferedSteps()
    if (knobThrottleState.size === 0) return
    const now = Date.now()
    for (const [id, entry] of knobThrottleState.entries()) {
      if (entry.timer) {
        clearTimeout(entry.timer)
        entry.timer = null
      }
      if (entry.pendingCmd) {
        const cmd = entry.pendingCmd
        entry.pendingCmd = null
        entry.lastSentAt = now
        lastLightDispatchAt.set(id, now)
        api.sendDeviceCommand(id, cmd).then(applySingleDeviceState).catch(() => {})
      }
    }
  }

  function hideOsdImmediately() {
    flushPendingKnobCommands()
    pauseAutoHideTimer()
    state.value.visible = false
    state.value.mode = 'IDLE'
    state.value.activeDeviceId = null
    state.value.isCountingDown = false
    state.value.isStandalone = false
    state.value.standaloneStep = 0
  }

  function dispatchKnobCommandThrottled(id: string, cmd: DeviceCommandDTO, throttleMs = KNOB_THROTTLE_MS) {
    const now = Date.now()
    let entry = knobThrottleState.get(id)
    if (!entry) {
      entry = { timer: null, lastSentAt: 0, pendingCmd: null }
      knobThrottleState.set(id, entry)
    }

    entry.pendingCmd = {
      ...(entry.pendingCmd ?? {}),
      ...cmd,
    }

    const elapsed = now - entry.lastSentAt
    if (elapsed >= throttleMs) {
      if (entry.timer) {
        clearTimeout(entry.timer)
        entry.timer = null
      }
      const toSend = entry.pendingCmd
      entry.pendingCmd = null
      entry.lastSentAt = now
      lastLightDispatchAt.set(id, now)
      api.sendDeviceCommand(id, toSend).then(applySingleDeviceState).catch(() => {})
      return
    }

    if (!entry.timer) {
      const waitMs = Math.max(16, throttleMs - elapsed)
      entry.timer = setTimeout(() => {
        const current = knobThrottleState.get(id)
        if (!current) return
        current.timer = null
        if (!current.pendingCmd) return
        const toSend = current.pendingCmd
        current.pendingCmd = null
        const sentAt = Date.now()
        current.lastSentAt = sentAt
        lastLightDispatchAt.set(id, sentAt)
        api.sendDeviceCommand(id, toSend).then(applySingleDeviceState).catch(() => {})
      }, waitMs)
    }
  }

  function enterSlotByIndex(slotIdx: number) {
    flushPendingKnobCommands()
    if (slotIdx < 0 || slotIdx >= state.value.slotOrder.length) {
      hideOsdImmediately()
      return
    }
    const slot = state.value.slotOrder[slotIdx]!
    state.value.isStandalone = false
    state.value.standaloneStep = 0
    state.value.activeSlotIndex = slotIdx
    state.value.mode = slot
    state.value.activeDeviceId = KNOB_SLOT_METADATA[slot].deviceId
    resetAutoHideTimer()
  }

  function enterStandaloneSlot(slot: OsdDisplaySlot) {
    flushPendingKnobCommands()
    state.value.isStandalone = true
    state.value.standaloneStep = 0
    state.value.mode = slot
    state.value.activeDeviceId = KNOB_SLOT_METADATA[slot].deviceId
    const idx = state.value.slotOrder.indexOf(slot as OsdKnobSlot)
    state.value.activeSlotIndex = idx >= 0 ? idx : 0
    resetAutoHideTimer()
  }

  function executeLightToggle(
    deviceId: 'ceiling-light' | 'desk-light' | 'room-leds',
    title: string,
    icon: string
  ) {
    const dev = state.value.devices[deviceId]
    const nextOn = !(dev?.state.on ?? false)
    if (dev) dev.state.on = nextOn
    state.value.isStandalone = false
    state.value.standaloneStep = 0
    state.value.mode = 'TOAST'
    state.value.toastKind = 'device'
    state.value.sceneChips = []
    state.value.activeDeviceId = deviceId
    state.value.toastTitle = title
    state.value.toastSubtitle = nextOn ? 'Switched ON' : 'Switched OFF'
    state.value.toastIcon = icon
    resetAutoHideTimer()
    api.sendDeviceCommand(deviceId, { on: nextOn }).then(applySingleDeviceState).catch(() => {})
  }

  function previewBlindStep(direction: 'up' | 'down') {
    const blindAction = direction === 'up' ? 'stepUp' : 'stepDown'
    const dev = state.value.devices['blinds-all']
    const baseTarget = blindAwaitingReconcile
      ? state.value.blindTargetAngle
      : state.value.blindAngle
    const nextTarget = Math.max(
      0,
      Math.min(100, baseTarget + (direction === 'down' ? 10 : -10))
    )
    clearBlindReconcileTimer()
    blindAwaitingReconcile = true
    blindExtremeRetries = 0
    state.value.blindTargetAngle = nextTarget
    if (dev) {
      dev.state.lastAction = blindAction
    }
    state.value.isStandalone = true
    state.value.standaloneStep = 0
    state.value.mode = 'blind_angle'
    state.value.activeDeviceId = 'blinds-all'
    // Keep OSD calmly open with no countdown bar while blind step queue is active
    pauseAutoHideTimer()
    state.value.visible = true
  }

  function dispatchBlindSteps(direction: 'up' | 'down', steps: number): Promise<void> {
    const blindAction = direction === 'up' ? 'stepUp' : 'stepDown'
    const boostedSteps = computeBlindStepCount(
      direction,
      steps,
      state.value.blindTargetAngle,
      state.value.blindAngle
    )
    clearBlindReconcileTimer()
    blindAwaitingReconcile = true
    pauseAutoHideTimer()
    state.value.visible = true
    return api
      .sendDeviceCommand('blinds-all', { blindAction, steps: boostedSteps })
      .then(() => {})
      .catch(() => {})
  }

  function executeBlindMove(direction: 'up' | 'down') {
    clearBlindReconcileTimer()
    blindAwaitingReconcile = false
    blindExtremeRetries = 0
    state.value.blindTargetAngle = state.value.blindAngle
    const dev = state.value.devices['blinds-all']
    if (dev) {
      dev.state.lastAction = direction
    }
    state.value.isStandalone = false
    state.value.standaloneStep = 0
    state.value.mode = 'TOAST'
    state.value.toastKind = 'device'
    state.value.sceneChips = []
    state.value.activeDeviceId = 'blinds-all'
    state.value.toastTitle = 'Blinds'
    state.value.toastSubtitle = direction === 'up' ? 'Moving UP ▲' : 'Moving DOWN ▼'
    state.value.toastIcon =
      direction === 'up' ? 'fa-solid fa-angles-up' : 'fa-solid fa-angles-down'
    resetAutoHideTimer(900, 1800)
    api
      .sendDeviceCommand('blinds-all', { blindAction: direction })
      .then(applySingleDeviceState)
      .catch(() => {})
  }

  function executeSmartLightMemory() {
    const ceiling = state.value.devices['ceiling-light']
    const desk = state.value.devices['desk-light']
    const leds = state.value.devices['room-leds']

    const anyLightOn = Boolean(ceiling?.state.on || desk?.state.on || leds?.state.on)

    if (anyLightOn) {
      // Save current snapshot of all 3 lights and switch all active lights OFF
      const snapshot: SavedLightScene = {
        'ceiling-light': {
          on: Boolean(ceiling?.state.on),
        },
        'desk-light': {
          on: Boolean(desk?.state.on),
          brightness: desk?.state.brightness ?? state.value.deskBrightness ?? 75,
        },
        'room-leds': {
          on: Boolean(leds?.state.on),
          brightness: leds?.state.brightness ?? state.value.ledBrightness ?? 100,
          rgb: leds?.state.rgb ?? state.value.ledHex ?? '#00ff66',
        },
        savedAt: new Date().toISOString(),
      }
      state.value.savedLightScene = snapshot
      saveLightSceneToStorage()

      state.value.sceneChips = [
        {
          id: 'ceiling-light',
          label: 'Main Light',
          statusText: snapshot['ceiling-light'].on ? 'Saved ON → OFF' : 'OFF',
          active: snapshot['ceiling-light'].on,
        },
        {
          id: 'desk-light',
          label: 'Desk Light',
          statusText: snapshot['desk-light'].on
            ? `Saved ${snapshot['desk-light'].brightness}% → OFF`
            : 'OFF',
          active: snapshot['desk-light'].on,
        },
        {
          id: 'room-leds',
          label: 'LED Strips',
          statusText: snapshot['room-leds'].on
            ? `Saved ${snapshot['room-leds'].brightness}% • ${snapshot['room-leds'].rgb.toUpperCase()}`
            : 'OFF',
          active: snapshot['room-leds'].on,
          color: snapshot['room-leds'].rgb,
        },
      ]

      if (ceiling?.state.on) {
        ceiling.state.on = false
        api.sendDeviceCommand('ceiling-light', { on: false }).then(applySingleDeviceState).catch(() => {})
      }
      if (desk?.state.on) {
        desk.state.on = false
        api.sendDeviceCommand('desk-light', { on: false }).then(applySingleDeviceState).catch(() => {})
      }
      if (leds?.state.on) {
        leds.state.on = false
        api.sendDeviceCommand('room-leds', { on: false }).then(applySingleDeviceState).catch(() => {})
      }

      state.value.isStandalone = false
      state.value.standaloneStep = 0
      state.value.mode = 'TOAST'
      state.value.toastKind = 'scene_saved'
      state.value.activeDeviceId = null
      state.value.toastTitle = 'All Lights'
      state.value.toastSubtitle = 'Saved & OFF'
      state.value.toastIcon = 'fa-solid fa-moon'
      resetAutoHideTimer(900, 1800)
      return
    }

    // All lights are currently OFF -> Restore saved snapshot
    const saved = state.value.savedLightScene
    const hasAnySavedOn =
      saved['ceiling-light']?.on || saved['desk-light']?.on || saved['room-leds']?.on

    // Fallback if snapshot somehow had all lights off
    const targetCeilingOn = hasAnySavedOn ? Boolean(saved['ceiling-light']?.on) : true
    const targetDeskOn = hasAnySavedOn ? Boolean(saved['desk-light']?.on) : true
    const targetDeskBrightness = saved['desk-light']?.brightness || 75
    const targetLedsOn = hasAnySavedOn ? Boolean(saved['room-leds']?.on) : true
    const targetLedsBrightness = saved['room-leds']?.brightness || 100
    const targetLedsRgb = saved['room-leds']?.rgb || '#00ff66'

    if (ceiling) {
      ceiling.state.on = targetCeilingOn
      if (targetCeilingOn) {
        api.sendDeviceCommand('ceiling-light', { on: true }).then(applySingleDeviceState).catch(() => {})
      }
    }
    if (desk) {
      desk.state.on = targetDeskOn
      desk.state.brightness = targetDeskBrightness
      state.value.deskBrightness = targetDeskBrightness
      if (targetDeskOn) {
        api
          .sendDeviceCommand('desk-light', { on: true, brightness: targetDeskBrightness })
          .then(applySingleDeviceState)
          .catch(() => {})
      }
    }
    if (leds) {
      leds.state.on = targetLedsOn
      leds.state.brightness = targetLedsBrightness
      leds.state.rgb = targetLedsRgb
      state.value.ledBrightness = targetLedsBrightness
      state.value.ledHex = targetLedsRgb
      state.value.ledHue = hexToHue(targetLedsRgb)
      if (targetLedsOn) {
        api
          .sendDeviceCommand('room-leds', {
            on: true,
            brightness: targetLedsBrightness,
            rgb: targetLedsRgb,
          })
          .then(applySingleDeviceState)
          .catch(() => {})
      }
    }

    state.value.sceneChips = [
      {
        id: 'ceiling-light',
        label: 'Main Light',
        statusText: targetCeilingOn ? 'Restored ON' : 'Stayed OFF',
        active: targetCeilingOn,
      },
      {
        id: 'desk-light',
        label: 'Desk Light',
        statusText: targetDeskOn ? `Restored ${targetDeskBrightness}%` : 'Stayed OFF',
        active: targetDeskOn,
      },
      {
        id: 'room-leds',
        label: 'LED Strips',
        statusText: targetLedsOn
          ? `Restored ${targetLedsBrightness}% • ${targetLedsRgb.toUpperCase()}`
          : 'Stayed OFF',
        active: targetLedsOn,
        color: targetLedsRgb,
      },
    ]

    state.value.isStandalone = false
    state.value.standaloneStep = 0
    state.value.mode = 'TOAST'
    state.value.toastKind = 'scene_restored'
    state.value.activeDeviceId = null
    state.value.toastTitle = 'All Lights'
    state.value.toastSubtitle = 'Restored'
    state.value.toastIcon = 'fa-solid fa-sun'
    resetAutoHideTimer(900, 1800)
  }

  function applySlotKnobTurn(slot: OsdKnobSlot, dir: 1 | -1) {
    if (slot === 'desk_brightness') {
      const nextBrightness = Math.max(0, Math.min(100, state.value.deskBrightness + dir * 5))
      state.value.deskBrightness = nextBrightness
      const dev = state.value.devices['desk-light']
      if (dev) {
        dev.state.brightness = nextBrightness
        dev.state.on = nextBrightness > 0
      }
      resetAutoHideTimer(1000, 2000)
      dispatchKnobCommandThrottled('desk-light', { brightness: nextBrightness })
      return
    }

    if (slot === 'led_rgb') {
      const nextHue = ((state.value.ledHue + dir * 10) % 360 + 360) % 360
      const nextHex = hslToHex(nextHue, 100, 50)
      state.value.ledHue = nextHue
      state.value.ledHex = nextHex
      const dev = state.value.devices['room-leds']
      if (dev) {
        dev.state.on = true
        dev.state.rgb = nextHex
      }
      resetAutoHideTimer(1000, 2000)
      dispatchKnobCommandThrottled('room-leds', { rgb: nextHex })
      return
    }

    if (slot === 'led_brightness') {
      const nextBrightness = Math.max(0, Math.min(100, state.value.ledBrightness + dir * 5))
      state.value.ledBrightness = nextBrightness
      const dev = state.value.devices['room-leds']
      if (dev) {
        dev.state.brightness = nextBrightness
        dev.state.on = nextBrightness > 0
      }
      resetAutoHideTimer(1000, 2000)
      dispatchKnobCommandThrottled('room-leds', { brightness: nextBrightness })
    }
  }

  function triggerAction(action: OsdHardwareAction) {
    if (action !== 'knob_cw' && action !== 'knob_ccw') {
      flushPendingKnobCommands()
    }

    if (action === 'btn1_main_light') {
      executeLightToggle('ceiling-light', 'Main Light', 'fa-solid fa-lightbulb')
      return
    }

    if (action === 'btn2_blinds_up') {
      executeBlindMove('up')
      return
    }

    if (action === 'btn3_blinds_down') {
      executeBlindMove('down')
      return
    }

    if (action === 'btn4_desk_light') {
      executeLightToggle('desk-light', 'Desk Light', 'fa-solid fa-lamp')
      return
    }

    if (action === 'btn5_led_strips') {
      executeLightToggle('room-leds', 'LED Strip', 'fa-solid fa-wand-magic-sparkles')
      return
    }

    if (action === 'btn6_light_memory') {
      executeSmartLightMemory()
      return
    }

    if (action === 'knob_press') {
      // If a toast is currently active, knob click dismisses it immediately to idle
      if (state.value.visible && state.value.mode === 'TOAST') {
        hideOsdImmediately()
        return
      }

      // Standalone mode knob click handling
      if (state.value.visible && state.value.isStandalone) {
        if (state.value.mode === 'blind_angle' || state.value.mode === 'desk_brightness') {
          hideOsdImmediately()
          return
        }
        if (state.value.mode === 'led_rgb' || state.value.mode === 'led_brightness') {
          if (state.value.standaloneStep === 0) {
            flushPendingKnobCommands()
            const counterpart: OsdKnobSlot =
              state.value.mode === 'led_rgb' ? 'led_brightness' : 'led_rgb'
            state.value.mode = counterpart
            state.value.activeDeviceId = KNOB_SLOT_METADATA[counterpart].deviceId
            const idx = state.value.slotOrder.indexOf(counterpart)
            state.value.activeSlotIndex = idx >= 0 ? idx : 0
            state.value.standaloneStep = 1
            resetAutoHideTimer()
            return
          }
          hideOsdImmediately()
          return
        }
        hideOsdImmediately()
        return
      }

      if (!state.value.visible || state.value.mode === 'IDLE') {
        enterSlotByIndex(0)
        return
      }
      const nextIdx = state.value.activeSlotIndex + 1
      if (nextIdx >= state.value.slotOrder.length) {
        hideOsdImmediately()
      } else {
        enterSlotByIndex(nextIdx)
      }
      return
    }

    if (action === 'knob_cw' || action === 'knob_ccw') {
      const dir = action === 'knob_cw' ? 1 : -1

      // Blinds are controlled exclusively via Buttons 2 & 3 (short/long press); ignore knob turns while blind view is open
      if (state.value.visible && state.value.mode === 'blind_angle') {
        return
      }

      // Context jump when turning the knob while a device TOAST is visible
      if (state.value.visible && state.value.mode === 'TOAST') {
        const activeId = state.value.activeDeviceId
        const dev = activeId ? state.value.devices[activeId] : null
        if (dev?.id === 'blinds-all' || dev?.id === 'ceiling-light') {
          // Blinds use Buttons 2/3; ceiling light has no dimmer — keep toast as-is
          return
        } else if (dev?.id === 'desk-light' && dev.state.on) {
          enterStandaloneSlot('desk_brightness')
        } else if (dev?.id === 'room-leds' && dev.state.on) {
          const firstLed =
            state.value.slotOrder.find((s) => s === 'led_rgb' || s === 'led_brightness') ??
            'led_rgb'
          enterStandaloneSlot(firstLed)
        } else {
          enterSlotByIndex(0)
        }
      } else if (!state.value.visible || state.value.mode === 'IDLE') {
        enterSlotByIndex(0)
      }

      const activeSlot: OsdKnobSlot =
        state.value.mode !== 'IDLE' &&
        state.value.mode !== 'TOAST' &&
        state.value.mode !== 'blind_angle'
          ? (state.value.mode as OsdKnobSlot)
          : (state.value.slotOrder[state.value.activeSlotIndex] ?? 'desk_brightness')
      applySlotKnobTurn(activeSlot, dir)
    }
  }

  function resolveActionFromKeyCode(code: string): OsdHardwareAction | null {
    const entries = Object.entries(state.value.keymap) as Array<[OsdHardwareAction, string]>
    for (const [action, boundCode] of entries) {
      if (boundCode === code) return action
    }
    return ALT_DEFAULT_KEY_TO_ACTION[code] ?? null
  }

  function handleKeyDown(e: KeyboardEvent) {
    if (e.repeat) return
    const target = e.target as HTMLElement | null
    if (
      target &&
      (target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.tagName === 'SELECT' ||
        target.isContentEditable)
    ) {
      return
    }

    if (e.metaKey || e.ctrlKey || e.altKey) return

    if (state.value.learningAction) {
      e.preventDefault()
      // Listener is registered in the capture phase on window, so it runs before any
      // bubble-phase window listeners (e.g. settings.vue Escape-to-go-back); stop them all.
      e.stopImmediatePropagation()
      if (e.code !== 'Escape') {
        setKeyBinding(state.value.learningAction, e.code)
      }
      state.value.learningAction = null
      return
    }

    const action = resolveActionFromKeyCode(e.code)
    if (!action) return

    e.preventDefault()
    if (action === 'btn2_blinds_up') {
      getBlindButtonController().handleKeyDown('up')
      return
    }
    if (action === 'btn3_blinds_down') {
      getBlindButtonController().handleKeyDown('down')
      return
    }
    triggerAction(action)
  }

  function handleKeyUp(e: KeyboardEvent) {
    if (state.value.learningAction) return
    const action = resolveActionFromKeyCode(e.code)
    if (action === 'btn2_blinds_up') {
      e.preventDefault()
      getBlindButtonController().handleKeyUp('up')
    } else if (action === 'btn3_blinds_down') {
      e.preventDefault()
      getBlindButtonController().handleKeyUp('down')
    }
  }

  function handleWindowBlur() {
    blindButtonController?.cancelAll()
    state.value.blindPressDir = null
    if (blindAwaitingReconcile) {
      clearBlindReconcileTimer()
      blindAwaitingReconcile = false
      blindExtremeRetries = 0
      state.value.blindTargetAngle = state.value.blindAngle
      if (state.value.visible && state.value.mode === 'blind_angle') {
        resetAutoHideTimer(1000, 2000)
      }
    }
  }

  function connectSse() {
    if (!import.meta.client || eventSource) return

    try {
      const url = api.getDevicesEventsUrl()
      eventSource = new EventSource(url, { withCredentials: true })

      eventSource.onopen = () => {
        state.value.sseConnected = true
      }

      eventSource.addEventListener('device-snapshot', (evt: MessageEvent) => {
        try {
          const list = JSON.parse(evt.data) as SmartDeviceDTO[]
          if (Array.isArray(list)) {
            applyDeviceSnapshot(list)
          }
        } catch {
          // Ignore malformed JSON
        }
      })

      eventSource.addEventListener('device-state', (evt: MessageEvent) => {
        try {
          const dev = JSON.parse(evt.data) as SmartDeviceDTO
          if (dev && dev.id) {
            pendingSseDevices.set(dev.id, dev)
            scheduleSseFlush()
          }
        } catch {
          // Ignore malformed JSON
        }
      })

      eventSource.addEventListener('environment-state', (evt: MessageEvent) => {
        try {
          const env = JSON.parse(evt.data) as KnxEnvironmentDTO
          if (env && typeof env.sunElevation === 'number') {
            pendingSseEnv = env
            scheduleSseFlush()
          }
        } catch {
          // Ignore malformed JSON
        }
      })

      eventSource.addEventListener('knx-status', (evt: MessageEvent) => {
        try {
          const status = JSON.parse(evt.data)
          if (status && typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('smarthub-knx-status', { detail: status }))
          }
        } catch {
          // Ignore malformed JSON
        }
      })

      eventSource.onerror = () => {
        state.value.sseConnected = false
        if (eventSource) {
          eventSource.close()
          eventSource = null
        }
        if (!reconnectTimer) {
          reconnectTimer = setTimeout(() => {
            reconnectTimer = null
            connectSse()
          }, 5000)
        }
      }
    } catch {
      // Ignore EventSource init errors
    }
  }

  function initDeviceOsd() {
    if (!import.meta.client) return
    osdDestroyed = false
    loadPersistedPreferences()

    if (!listenerAttached) {
      // Capture phase guarantees this runs before page-level bubble listeners regardless of mount order
      window.addEventListener('keydown', handleKeyDown, { passive: false, capture: true })
      window.addEventListener('keyup', handleKeyUp, { passive: false })
      window.addEventListener('blur', handleWindowBlur)
      listenerAttached = true
    }

    api
      .fetchDevices()
      .then((res) => {
        if (res?.devices) {
          applyDeviceSnapshot(res.devices)
        }
        if (res?.environment) {
          applyEnvironmentState(res.environment)
        }
      })
      .catch(() => {})

    connectSse()
  }

  function destroyDeviceOsd() {
    flushPendingKnobCommands()
    osdDestroyed = true
    clearBlindReconcileTimer()
    blindAwaitingReconcile = false
    blindExtremeRetries = 0
    pendingSseDevices.clear()
    pendingSseEnv = null
    blindButtonController?.cancelAll()
    blindButtonController = null
    if (!import.meta.client) return
    if (listenerAttached) {
      window.removeEventListener('keydown', handleKeyDown, { capture: true })
      window.removeEventListener('keyup', handleKeyUp)
      window.removeEventListener('blur', handleWindowBlur)
      listenerAttached = false
    }
    if (hideTimer) {
      clearTimeout(hideTimer)
      hideTimer = null
    }
    if (idleDebounceTimer) {
      clearTimeout(idleDebounceTimer)
      idleDebounceTimer = null
    }
    if (reconnectTimer) {
      clearTimeout(reconnectTimer)
      reconnectTimer = null
    }
    if (eventSource) {
      eventSource.close()
      eventSource = null
    }
    if (sseFlushRafId !== null) {
      cancelAnimationFrame(sseFlushRafId)
      sseFlushRafId = null
    }
  }

  const activeDevice = computed(() => {
    const id = state.value.activeDeviceId
    return id ? state.value.devices[id] ?? null : null
  })

  return {
    state,
    activeDevice,
    initDeviceOsd,
    destroyDeviceOsd,
    triggerAction,
    enterSlotByIndex,
    enterStandaloneSlot,
    moveKnobSlot,
    setKeyBinding,
    resetKeymapToDefaults,
    startLearningKey,
    cancelLearningKey,
    hideOsdImmediately,
    flushPendingKnobCommands,
  }
}
