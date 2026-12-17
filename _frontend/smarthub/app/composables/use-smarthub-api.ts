interface GeocodeResponse {
  place: string
  formattedAddress: string
  coordinates: {
    lat: number
    lon: number
  }
}

export interface AutocompleteResult {
  description: string
  place_id: string
}

export interface CarRouteStep {
  instruction: string
  distanceMeters: number
  durationSeconds: number
}

export interface CarRouteResponse {
  departureTime: string
  arrivalTime: string
  durationSeconds: number
  durationInTrafficSeconds: number
  distanceMeters: number
  trafficCondition: 'normal' | 'moderate' | 'heavy'
  trafficDelayMinutes: number
  summary: string
  steps: CarRouteStep[]
  geometry?: [number, number][]
  provider: 'google' | 'osrm'
  timestamp: string
}

export type DeviceCategory = 'light' | 'outlet' | 'blind'
export type DeviceCapability = 'switch' | 'brightness' | 'rgb' | 'blind_move' | 'blind_angle'
export type BlindAction = 'up' | 'down' | 'stop' | 'stepUp' | 'stepDown'

export interface SmartDeviceState {
  on?: boolean
  brightness?: number
  rgb?: string
  lastAction?: BlindAction | null
  heightPos?: number
  slatAngle?: number
  updatedAt: string | null
}

export interface SmartDeviceDTO {
  id: string
  name: string
  room: string
  category: DeviceCategory
  capabilities: DeviceCapability[]
  state: SmartDeviceState
}

export interface DeviceCommandDTO {
  on?: boolean
  brightness?: number
  rgb?: string
  blindAction?: BlindAction
  steps?: number
  slatAngle?: number
}

export interface KnxConnectionStatusDTO {
  enabled: boolean
  connected: boolean
  protocol: string
  multicastIp: string
  port: number
  physAddr: string
  lastTelegram: string | null
  updatedAt: string
}

export type TofControlMode = 'auto' | 'manual'

export type TofPresenceState =
  | 'SLEEPING'
  | 'PRE_WAKE'
  | 'ACTIVE'
  | 'GRACE'
  | 'ROUTINE'
  | 'COOLDOWN'
  | 'MANUAL'

export type AmbientBrightnessMode = 'auto' | 'manual'

export interface AmbientBrightnessDTO {
  mode: AmbientBrightnessMode
  score: number
  daylightScore: number
  artificialScore: number
  effectiveLux: number
  knxSource: 'knx' | 'fallback'
}

export interface TofPresenceConfigDTO {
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

export interface TofDisplayCommandDTO {
  id: number
  mode: TofControlMode
  displayOn: boolean | null
}

export interface TofStateDTO {
  connected: boolean
  distanceCm: number | null
  displayOn: boolean | null
  updatedAt: string | null
  sensorTimestamp?: string | null
  watchers?: number
  mode?: TofControlMode | null
  state?: TofPresenceState | null
  graceRemainingS?: number | null
  routineActive?: boolean
  appliedConfigVersion?: number | null
  config?: TofPresenceConfigDTO
  command?: TofDisplayCommandDTO
  currentBrightness?: number | null
  targetBrightness?: number
  ambient?: AmbientBrightnessDTO
}

export interface DevStatusResponse {
  timestamp: string
  knx: KnxConnectionStatusDTO
  tof?: TofStateDTO
  apis: {
    backend: {
      status: 'ok' | 'error'
      uptimeSeconds: number
      timestamp: string
      latencyMs?: number
    }
    csaTransit: {
      status: 'ok' | 'loading' | 'error'
      ready: boolean
      backend: string
    }
    carRouting?: {
      provider: string
      keyConfigured: boolean
      cachedEntries: number
      lastSuccess: string | null
      lastError: string | null
      status: 'ok' | 'degraded' | 'error'
    }
    weather: {
      provider: string
      cachedEntries: number
      lastSuccess: string | null
      lastError: string | null
      status: 'ok' | 'error'
    }
    googlePlaces: {
      provider: string
      keyConfigured: boolean
      cachedEntries: number
      lastError: string | null
      status: 'ok' | 'missing_key' | 'error'
    }
    googleAuth: {
      status: 'ok' | 'not_connected'
      connected: boolean
      email: string | null
    }
  }
}

export type DevLogLevel = 'info' | 'warn' | 'error'

export interface DevLogEntry {
  id: number
  timestamp: string
  level: DevLogLevel
  message: string
}

export interface DevLogsResponse {
  entries: DevLogEntry[]
  latestId: number
}

export interface KnxEnvironmentDTO {
  sunElevation: number
  sunAzimuth: number
  luxWest: number
  luxSouth: number
  luxMax: number
  outdoorTemp: number
  raining: boolean
  solarRadiation: number
  source: 'knx' | 'fallback'
  updatedAt: string | null
}

interface ServiceStatusResponse {
  status: 'ok' | 'loading' | 'error'
  backend: string
  timestamp: string
}

import { ApiError, toApiError, type ApiErrorKind } from '../utils/api-error'

export { ApiError, toApiError, type ApiErrorKind }

type QueryValue = string | number

export function useSmarthubApi() {
  const config = useRuntimeConfig()
  const apiBase = String(config.public.apiBaseUrl || '').replace(/\/$/, '')

  const buildUrl = (path: string) => `${apiBase}${path}`

  const request = async <T>(
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    path: string,
    options: { query?: Record<string, QueryValue>; body?: unknown; headers?: Record<string, string> } = {}
  ) => {
    try {
      return await $fetch<T>(buildUrl(path), {
        method,
        query: options.query,
        body: options.body,
        headers: options.headers,
        credentials: 'include'
      })
    } catch (error) {
      throw toApiError(error)
    }
  }

  const get = async <T>(path: string, query: Record<string, QueryValue>) => {
    return request<T>('GET', path, { query })
  }

  const post = async <T>(path: string, body: unknown) => {
    return request<T>('POST', path, { body })
  }

  const put = async <T>(path: string, body: unknown) => {
    return request<T>('PUT', path, { body })
  }

  const del = async <T>(path: string) => {
    return request<T>('DELETE', path, {})
  }

  const geocodePlace = async (place: string): Promise<GeocodeResponse> => {
    return get<GeocodeResponse>('/api/places/geocode', { place })
  }

  const autocompletePlace = async (query: string): Promise<AutocompleteResult[]> => {
    return get<AutocompleteResult[]>('/api/places/autocomplete', { q: query })
  }

  const fetchServiceStatus = async (): Promise<ServiceStatusResponse> => {
    try {
      return await $fetch<ServiceStatusResponse>(buildUrl('/api/bus/test'), { credentials: 'include' })
    } catch (error) {
      throw toApiError(error)
    }
  }

  const login = async (email: string, password: string) => {
    return post<{ id: string; email: string; name: string }>('/api/auth/login', { email, password })
  }

  const register = async (name: string, email: string, password: string) => {
    return post<{ id: string; email: string; name: string }>('/api/auth/register', { name, email, password })
  }

  const logout = async () => {
    return post<{ status: string }>('/api/auth/logout', {})
  }

  const fetchMe = async () => {
    return request<{ user: { id: string; email: string; name: string }; googleConnected: boolean; googleEmail: string | null }>(
      'GET',
      '/api/auth/me',
      {
        headers: {
          'Cache-Control': 'no-cache, no-store, must-revalidate',
          'Pragma': 'no-cache',
          'Expires': '0'
        }
      } as any
    )
  }

  const updateMe = async (updates: { name?: string; email?: string; password?: string }) => {
    return put<{ status: string }>('/api/auth/me', updates)
  }

  const fetchSettings = async () => {
    return request<Record<string, unknown>>('GET', '/api/settings', {})
  }

  const updateSettings = async (settings: Record<string, unknown>) => {
    return request<Record<string, unknown>>('PUT', '/api/settings', { body: settings })
  }

  const fetchRoutines = async () => {
    return request<any[]>('GET', '/api/routines', {})
  }

  const createRoutine = async (routine: Record<string, unknown>) => {
    return request<any>('POST', '/api/routines', { body: routine })
  }

  const updateRoutine = async (id: string, routine: Record<string, unknown>) => {
    return request<any>('PUT', `/api/routines/${id}`, { body: routine })
  }

  const deleteRoutine = async (id: string) => {
    return request<any>('DELETE', `/api/routines/${id}`, {})
  }

  const fetchDevices = async (): Promise<{ devices: SmartDeviceDTO[]; environment?: KnxEnvironmentDTO }> => {
    return request<{ devices: SmartDeviceDTO[]; environment?: KnxEnvironmentDTO }>('GET', '/api/devices', {})
  }

  const sendDeviceCommand = async (id: string, cmd: DeviceCommandDTO): Promise<SmartDeviceDTO> => {
    return request<SmartDeviceDTO>('POST', `/api/devices/${id}`, { body: cmd })
  }

  const getDevicesEventsUrl = (): string => {
    return buildUrl('/api/devices/events')
  }

  const fetchDevStatus = async (): Promise<DevStatusResponse> => {
    return request<DevStatusResponse>('GET', '/api/dev/status', {})
  }

  const fetchDevLogs = async (params: { since?: number; limit?: number } = {}): Promise<DevLogsResponse> => {
    const query: Record<string, QueryValue> = {}
    if (params.since !== undefined) query.since = params.since
    if (params.limit !== undefined) query.limit = params.limit
    return request<DevLogsResponse>('GET', '/api/dev/logs', { query })
  }

  const getDevLogsStreamUrl = (params: { since?: number; limit?: number } = {}): string => {
    const search = new URLSearchParams()
    if (params.since !== undefined) search.set('since', String(params.since))
    if (params.limit !== undefined) search.set('limit', String(params.limit))
    const qs = search.toString()
    return buildUrl(qs ? `/api/dev/logs/stream?${qs}` : '/api/dev/logs/stream')
  }

  const getDevTofStreamUrl = (): string => {
    return buildUrl('/api/dev/tof/stream')
  }

  const setDevDisplayState = async (
    payload: boolean | { on: boolean } | { mode: 'auto' }
  ): Promise<{ ok: boolean; command: TofDisplayCommandDTO }> => {
    const body = typeof payload === 'boolean' ? { on: payload } : payload
    return request<{ ok: boolean; command: TofDisplayCommandDTO }>('POST', '/api/dev/tof/display', {
      body,
    })
  }

  const fetchCarRoute = async (params: {
    lat_a: number
    lon_a: number
    lat_b: number
    lon_b: number
    arrival_time?: string
    departure_time?: string
  }): Promise<CarRouteResponse> => {
    return request<CarRouteResponse>('GET', '/api/car/route', { query: params })
  }

  return {
    get,
    post,
    put,
    del,
    geocodePlace,
    autocompletePlace,
    fetchServiceStatus,
    fetchCarRoute,
    login,
    register,
    logout,
    fetchMe,
    updateMe,
    fetchSettings,
    updateSettings,
    fetchRoutines,
    createRoutine,
    updateRoutine,
    deleteRoutine,
    fetchDevices,
    sendDeviceCommand,
    getDevicesEventsUrl,
    fetchDevStatus,
    fetchDevLogs,
    getDevLogsStreamUrl,
    getDevTofStreamUrl,
    setDevDisplayState,
  }
}
