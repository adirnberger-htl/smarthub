export type StayAwakePresetKey = '15s' | '45s' | '2m' | '5m'

export interface StayAwakePreset {
  readonly key: StayAwakePresetKey
  readonly label: string
  readonly seconds: number
}

export const STAY_AWAKE_PRESETS: readonly StayAwakePreset[] = [
  { key: '15s', label: '15s', seconds: 15 },
  { key: '45s', label: '45s', seconds: 45 },
  { key: '2m', label: '2 min', seconds: 120 },
  { key: '5m', label: '5 min', seconds: 300 },
] as const

export type BrightnessComfortPresetKey = 'cozy' | 'balanced' | 'brighter'

export interface BrightnessComfortPreset {
  readonly key: BrightnessComfortPresetKey
  readonly label: string
  readonly minBrightness: number
  readonly maxBrightness: number
  readonly wakeFadeDurationMs: number
}

export const BRIGHTNESS_COMFORT_PRESETS: Readonly<Record<BrightnessComfortPresetKey, BrightnessComfortPreset>> = {
  cozy: {
    key: 'cozy',
    label: 'Cozy',
    minBrightness: 4,
    maxBrightness: 70,
    wakeFadeDurationMs: 1200,
  },
  balanced: {
    key: 'balanced',
    label: 'Balanced',
    minBrightness: 8,
    maxBrightness: 92,
    wakeFadeDurationMs: 1000,
  },
  brighter: {
    key: 'brighter',
    label: 'Brighter',
    minBrightness: 18,
    maxBrightness: 100,
    wakeFadeDurationMs: 700,
  },
} as const

export const BRIGHTNESS_COMFORT_LIST: readonly BrightnessComfortPreset[] = [
  BRIGHTNESS_COMFORT_PRESETS.cozy,
  BRIGHTNESS_COMFORT_PRESETS.balanced,
  BRIGHTNESS_COMFORT_PRESETS.brighter,
] as const

export type RoiConePresetKey = 'full' | 'narrow' | 'doorway'

export interface RoiConePreset {
  readonly key: RoiConePresetKey
  readonly label: string
  readonly roiWidth: number
  readonly roiHeight: number
  readonly roiOffsetX: number
  readonly roiOffsetY: number
}

export const ROI_CONE_PRESETS: Readonly<Record<RoiConePresetKey, RoiConePreset>> = {
  full: {
    key: 'full',
    label: 'Full Room (16×16)',
    roiWidth: 16,
    roiHeight: 16,
    roiOffsetX: 0,
    roiOffsetY: 0,
  },
  narrow: {
    key: 'narrow',
    label: 'Narrow Center (8×16)',
    roiWidth: 8,
    roiHeight: 16,
    roiOffsetX: 0,
    roiOffsetY: 0,
  },
  doorway: {
    key: 'doorway',
    label: 'Aim Doorway (8×16 +3)',
    roiWidth: 8,
    roiHeight: 16,
    roiOffsetX: 3,
    roiOffsetY: 0,
  },
} as const

export const ROI_CONE_LIST: readonly RoiConePreset[] = [
  ROI_CONE_PRESETS.full,
  ROI_CONE_PRESETS.narrow,
  ROI_CONE_PRESETS.doorway,
] as const

/**
 * Automatically derives the pre-wake approach zone distance from the active wake distance.
 * Keeps `activeDistanceCm <= preWakeDistanceCm <= 400` for valid active distances (30–350 cm).
 */
export function derivePreWakeCm(activeDistanceCm: number): number {
  const active = Math.round(activeDistanceCm)
  return Math.min(400, Math.max(active, active + 140))
}

export function matchStayAwakePreset(graceSeconds: number): StayAwakePresetKey | 'custom' {
  const rounded = Math.round(graceSeconds)
  const match = STAY_AWAKE_PRESETS.find((preset) => preset.seconds === rounded)
  return match ? match.key : 'custom'
}

export interface BrightnessComfortFields {
  minBrightness: number
  maxBrightness: number
  wakeFadeDurationMs: number
}

export function matchBrightnessComfortPreset(
  settings: BrightnessComfortFields
): BrightnessComfortPresetKey | 'custom' {
  for (const preset of BRIGHTNESS_COMFORT_LIST) {
    if (
      settings.minBrightness === preset.minBrightness &&
      settings.maxBrightness === preset.maxBrightness &&
      settings.wakeFadeDurationMs === preset.wakeFadeDurationMs
    ) {
      return preset.key
    }
  }
  return 'custom'
}

export interface RoiConeFields {
  roiWidth: number
  roiHeight: number
  roiOffsetX: number
  roiOffsetY: number
}

export function matchRoiPreset(roi: RoiConeFields): RoiConePresetKey | 'custom' {
  for (const preset of ROI_CONE_LIST) {
    if (
      roi.roiWidth === preset.roiWidth &&
      roi.roiHeight === preset.roiHeight &&
      roi.roiOffsetX === preset.roiOffsetX &&
      roi.roiOffsetY === preset.roiOffsetY
    ) {
      return preset.key
    }
  }
  return 'custom'
}

export function formatWakeDistanceMeters(cm: number): string {
  const rounded = Math.round(cm)
  const meters = rounded / 100
  return rounded % 10 === 0 ? `${meters.toFixed(1)} m` : `${meters.toFixed(2)} m`
}

export function formatGraceShort(seconds: number): string {
  const rounded = Math.round(seconds)
  if (rounded >= 60 && rounded % 60 === 0) {
    return `${rounded / 60} min`
  }
  return `${rounded}s`
}

function formatSignedOffset(value: number): string {
  const rounded = Math.round(value)
  return rounded > 0 ? `+${rounded}` : `${rounded}`
}

export function formatRoiSummary(roi: RoiConeFields): string {
  const size = `${roi.roiWidth}×${roi.roiHeight}`
  if (roi.roiOffsetX === 0 && roi.roiOffsetY === 0) {
    return `${size} · Center`
  }
  return `${size} · (${formatSignedOffset(roi.roiOffsetX)}, ${formatSignedOffset(roi.roiOffsetY)})`
}

export interface AdvancedSummaryFields {
  preWakeDistanceCm: number
  preWakeAbortMs: number
  autoBrightnessEnabled: boolean
  minBrightness: number
  maxBrightness: number
  manualBrightness: number
}

export function formatAdvancedSummary(p: AdvancedSummaryFields): string {
  const abortSec = (p.preWakeAbortMs / 1000).toFixed(1)
  const brightnessPart = p.autoBrightnessEnabled
    ? `${p.minBrightness}–${p.maxBrightness}%`
    : `Manual ${p.manualBrightness}%`
  return `Pre-wake ${p.preWakeDistanceCm}cm · ${abortSec}s · ${brightnessPart}`
}
