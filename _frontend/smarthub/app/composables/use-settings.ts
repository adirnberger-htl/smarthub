import { computed } from 'vue'

// Monotonic sequence shared across useSettings() callers so only the latest save applies server presence
let globalSettingsSaveSeq = 0

export type AlarmItem = {
  id: string
  time: string
  enabled: boolean
}

export type RoutineCoords = {
  address: string
  lat: number
  lon: number
  formattedAddress?: string
}

export type RoutineItem = {
  id: string
  name: string
  startTime: string
  endTime: string
  arrivalTime: string
  destination: string
  startAddress: string
  startCoords?: RoutineCoords
  destCoords?: RoutineCoords
  transportMode: 'bus' | 'car'
  activeDays: number[] // 0 = Sun, 1 = Mon, ..., 6 = Sat
  alarms: AlarmItem[]
}

export type PresenceSettings = {
  version: number
  enabled: boolean
  activeDistanceCm: number
  preWakeDistanceCm: number
  preWakeAbortMs: number
  graceSeconds: number
  cooldownSeconds: number
  routineWakeEnabled: boolean
  roiWidth: number
  roiHeight: number
  roiOffsetX: number
  roiOffsetY: number
  wakeFadeEnabled: boolean
  wakeFadeDurationMs: number
  autoBrightnessEnabled: boolean
  minBrightness: number
  maxBrightness: number
  manualBrightness: number
}

export const DEFAULT_PRESENCE_SETTINGS: Readonly<PresenceSettings> = {
  version: 0,
  enabled: true,
  activeDistanceCm: 200,
  preWakeDistanceCm: 350,
  preWakeAbortMs: 2000,
  graceSeconds: 45,
  cooldownSeconds: 5,
  routineWakeEnabled: true,
  roiWidth: 16,
  roiHeight: 16,
  roiOffsetX: 0,
  roiOffsetY: 0,
  wakeFadeEnabled: true,
  wakeFadeDurationMs: 1000,
  autoBrightnessEnabled: true,
  minBrightness: 8,
  maxBrightness: 92,
  manualBrightness: 45,
}

function clampPresenceInt(val: unknown, min: number, max: number, fallback: number): number {
  const num = typeof val === 'number' ? val : Number(val)
  if (!Number.isFinite(num)) return fallback
  return Math.min(max, Math.max(min, Math.round(num)))
}

export function mergePresenceSettings(raw: unknown): PresenceSettings {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  const activeDistanceCm = clampPresenceInt(src.activeDistanceCm, 30, 350, DEFAULT_PRESENCE_SETTINGS.activeDistanceCm)
  const preWakeDistanceCm = clampPresenceInt(
    src.preWakeDistanceCm,
    activeDistanceCm,
    400,
    Math.max(activeDistanceCm, DEFAULT_PRESENCE_SETTINGS.preWakeDistanceCm)
  )
  const minBrightness = clampPresenceInt(src.minBrightness, 0, 80, DEFAULT_PRESENCE_SETTINGS.minBrightness)
  const maxBrightness = clampPresenceInt(
    src.maxBrightness,
    minBrightness,
    100,
    Math.max(minBrightness, DEFAULT_PRESENCE_SETTINGS.maxBrightness)
  )
  return {
    version: typeof src.version === 'number' && Number.isFinite(src.version) && src.version >= 0 ? Math.floor(src.version) : 0,
    enabled: typeof src.enabled === 'boolean' ? src.enabled : DEFAULT_PRESENCE_SETTINGS.enabled,
    activeDistanceCm,
    preWakeDistanceCm,
    preWakeAbortMs: clampPresenceInt(src.preWakeAbortMs, 1000, 2500, DEFAULT_PRESENCE_SETTINGS.preWakeAbortMs),
    graceSeconds: clampPresenceInt(src.graceSeconds, 5, 300, DEFAULT_PRESENCE_SETTINGS.graceSeconds),
    cooldownSeconds: clampPresenceInt(src.cooldownSeconds, 3, 30, DEFAULT_PRESENCE_SETTINGS.cooldownSeconds),
    routineWakeEnabled: typeof src.routineWakeEnabled === 'boolean' ? src.routineWakeEnabled : DEFAULT_PRESENCE_SETTINGS.routineWakeEnabled,
    roiWidth: clampPresenceInt(src.roiWidth, 4, 16, DEFAULT_PRESENCE_SETTINGS.roiWidth),
    roiHeight: clampPresenceInt(src.roiHeight, 4, 16, DEFAULT_PRESENCE_SETTINGS.roiHeight),
    roiOffsetX: clampPresenceInt(src.roiOffsetX, -6, 6, DEFAULT_PRESENCE_SETTINGS.roiOffsetX),
    roiOffsetY: clampPresenceInt(src.roiOffsetY, -6, 6, DEFAULT_PRESENCE_SETTINGS.roiOffsetY),
    wakeFadeEnabled: typeof src.wakeFadeEnabled === 'boolean' ? src.wakeFadeEnabled : DEFAULT_PRESENCE_SETTINGS.wakeFadeEnabled,
    wakeFadeDurationMs: clampPresenceInt(src.wakeFadeDurationMs, 0, 2500, DEFAULT_PRESENCE_SETTINGS.wakeFadeDurationMs),
    autoBrightnessEnabled: typeof src.autoBrightnessEnabled === 'boolean' ? src.autoBrightnessEnabled : DEFAULT_PRESENCE_SETTINGS.autoBrightnessEnabled,
    minBrightness,
    maxBrightness,
    manualBrightness: clampPresenceInt(src.manualBrightness, 0, 100, DEFAULT_PRESENCE_SETTINGS.manualBrightness),
  }
}

export type GlobalSettings = {
  clockType: 'digital' | 'analog'
  displaySpeed: 'very-slow' | 'slow' | 'medium' | 'fast' | 'very-fast'
  weatherLocation: string
  theme: 'light' | 'dark' | 'auto'
  themeSchedule?: { light: string; dark: string }
  devOverlayEnabled: boolean
  presence: PresenceSettings
}

export type Settings = {
  global: GlobalSettings
  routines: RoutineItem[]
}

// Convert API routine response to frontend RoutineItem
function apiToRoutineItem(r: any): RoutineItem {
  const startAddress = r.startAddress || ''
  const destination = r.destination || ''
  const rawStartCoords = r.config?.startCoords
  const rawDestCoords = r.config?.destCoords

  return {
    id: r.id,
    name: r.name || 'Routine',
    startTime: r.startTime || '08:00',
    endTime: r.endTime || '09:00',
    arrivalTime: r.arrivalTime || '08:00',
    destination,
    startAddress,
    startCoords: rawStartCoords && rawStartCoords.address === startAddress ? rawStartCoords : undefined,
    destCoords: rawDestCoords && rawDestCoords.address === destination ? rawDestCoords : undefined,
    transportMode: r.transportMode || 'bus',
    activeDays: r.days || [],
    alarms: r.config?.alarms || []
  }
}

// Convert frontend RoutineItem to API request body
function routineItemToApi(item: RoutineItem): Record<string, unknown> {
  const startCoords = item.startCoords && item.startCoords.address === item.startAddress ? item.startCoords : undefined
  const destCoords = item.destCoords && item.destCoords.address === item.destination ? item.destCoords : undefined

  return {
    name: item.name || 'Routine',
    start_time: item.startTime,
    end_time: item.endTime,
    arrival_time: item.arrivalTime,
    days: item.activeDays || [],
    transport_mode: item.transportMode || 'bus',
    destination: item.destination || '',
    start_address: item.startAddress || '',
    config: {
      alarms: item.alarms || [],
      ...(startCoords ? { startCoords } : {}),
      ...(destCoords ? { destCoords } : {})
    }
  }
}

export function useSettings() {
  const state = useState<Settings>('app-settings', () => ({
    global: {
      clockType: 'digital',
      displaySpeed: 'medium',
      weatherLocation: 'Linz, Austria',
      theme: 'light',
      devOverlayEnabled: false,
      presence: { ...DEFAULT_PRESENCE_SETTINGS },
    },
    routines: []
  }))
  
  const currentHM = useState<string>('app-time', () => {
    const d = new Date()
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  })

  // Start time updates if in browser
  if (import.meta.client) {
    if (!(window as any)._smarthub_theme_timer) {
      (window as any)._smarthub_theme_timer = setInterval(() => {
        const d = new Date()
        currentHM.value = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
      }, 60000)
    }
  }

  const resolvedTheme = computed(() => {
    const settings = state.value.global
    if (settings.theme === 'auto') {
      const schedule = settings.themeSchedule || { light: '07:00', dark: '19:00' }
      const now = currentHM.value || '00:00'
      const light = schedule.light
      const dark = schedule.dark
      
      if (light < dark) {
        if (now >= light && now < dark) return 'light'
        return 'dark'
      } else {
        if (now >= dark && now < light) return 'dark'
        return 'light'
      }
    }
    return settings.theme || 'light'
  })

  const loadFromServer = async () => {
    const { fetchSettings, fetchRoutines } = useSmarthubApi()
    try {
      const [settings, routines] = await Promise.all([
        fetchSettings(),
        fetchRoutines()
      ])
      state.value.global = {
        clockType: (settings as any).clockType || 'digital',
        displaySpeed: (settings as any).displaySpeed || (settings as any).scrollSpeed || 'medium',
        weatherLocation: (settings as any).weatherLocation || 'Linz, Austria',
        theme: (settings as any).theme || 'light',
        themeSchedule: (settings as any).themeSchedule,
        devOverlayEnabled: Boolean((settings as any).devOverlayEnabled),
        presence: mergePresenceSettings((settings as any).presence),
      }
      state.value.routines = routines.map(apiToRoutineItem)
    } catch (e) {
      console.error('Failed to load settings from server', e)
    }
  }

  // Load from API on first use
  useAsyncData('app-settings-load', async () => {
    await loadFromServer()
    return true
  })

  function getGlobalSettings(): GlobalSettings {
    return state.value.global
  }

  // ...

  async function saveGlobalSettings() {
    const { updateSettings } = useSmarthubApi()
    const saveSeq = ++globalSettingsSaveSeq
    try {
      const normalizedPresence = mergePresenceSettings(state.value.global.presence)
      state.value.global.presence = normalizedPresence
      const saved = await updateSettings({
        clockType: state.value.global.clockType,
        displaySpeed: state.value.global.displaySpeed,
        weatherLocation: state.value.global.weatherLocation,
        theme: state.value.global.theme,
        themeSchedule: state.value.global.themeSchedule,
        devOverlayEnabled: state.value.global.devOverlayEnabled,
        presence: normalizedPresence,
      })
      // Ignore stale responses: a newer save started while this one was in flight
      if (saveSeq === globalSettingsSaveSeq && saved && (saved as any).presence) {
        state.value.global.presence = mergePresenceSettings((saved as any).presence)
      }
    } catch (e) {
      console.error('Failed to save settings', e)
    }
  }

  async function addRoutineItem(): Promise<RoutineItem> {
    const { createRoutine } = useSmarthubApi()
    const now = new Date()
    const hh = String(now.getHours()).padStart(2, '0')
    const mm = String(now.getMinutes()).padStart(2, '0')
    const currentTime = `${hh}:${mm}`

    const newItem: RoutineItem = {
      id: crypto.randomUUID(), // temporary
      name: 'Routine',
      startTime: '06:00',
      endTime: '08:30',
      arrivalTime: '08:00',
      destination: '',
      startAddress: '',
      transportMode: 'bus',
      activeDays: [1, 2, 3, 4, 5],
      alarms: []
    }

    try {
      const created = await createRoutine(routineItemToApi(newItem))
      const item = apiToRoutineItem(created)
      state.value.routines.push(item)
      return item
    } catch (e) {
      console.error('Failed to create routine', e)
      // Add locally as fallback
      state.value.routines.push(newItem)
      return newItem
    }
  }

  async function updateRoutineItem(updated: RoutineItem) {
    const idx = state.value.routines.findIndex(r => r.id === updated.id)
    if (idx !== -1) {
      state.value.routines[idx] = { ...updated }
    }

    // Debounced save to server
    debouncedSaveRoutine(updated)
  }

  // Debounce map for routine saves
  const saveTimers = new Map<string, ReturnType<typeof setTimeout>>()

  function debouncedSaveRoutine(item: RoutineItem) {
    const existing = saveTimers.get(item.id)
    if (existing) clearTimeout(existing)

    saveTimers.set(item.id, setTimeout(async () => {
      saveTimers.delete(item.id)
      const { updateRoutine } = useSmarthubApi()
      try {
        await updateRoutine(item.id, routineItemToApi(item))
      } catch (e) {
        console.error('Failed to update routine', e)
      }
    }, 500))
  }

  async function removeRoutineItem(id: string) {
    state.value.routines = state.value.routines.filter(r => r.id !== id)
    const { deleteRoutine } = useSmarthubApi()
    try {
      await deleteRoutine(id)
    } catch (e) {
      console.error('Failed to delete routine', e)
    }
  }

  return {
    state,
    currentHM,
    resolvedTheme,
    getGlobalSettings,
    addRoutineItem,
    updateRoutineItem,
    removeRoutineItem,
    saveGlobalSettings,
    loadFromServer,
  }
}
