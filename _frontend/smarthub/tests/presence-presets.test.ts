import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  derivePreWakeCm,
  STAY_AWAKE_PRESETS,
  BRIGHTNESS_COMFORT_PRESETS,
  ROI_CONE_PRESETS,
  matchStayAwakePreset,
  matchBrightnessComfortPreset,
  matchRoiPreset,
  formatWakeDistanceMeters,
  formatGraceShort,
  formatRoiSummary,
  formatAdvancedSummary,
} from '../app/utils/presence-presets.ts'

describe('derivePreWakeCm', () => {
  it('adds 140 cm to active distance when below cap', () => {
    assert.equal(derivePreWakeCm(30), 170)
    assert.equal(derivePreWakeCm(50), 190)
    assert.equal(derivePreWakeCm(200), 340)
    assert.equal(derivePreWakeCm(260), 400)
  })

  it('clamps derived pre-wake distance at 400 cm', () => {
    assert.equal(derivePreWakeCm(265), 400)
    assert.equal(derivePreWakeCm(300), 400)
    assert.equal(derivePreWakeCm(350), 400)
  })
})

describe('STAY_AWAKE_PRESETS & matchStayAwakePreset', () => {
  it('exposes the 4 expected presets', () => {
    assert.deepEqual(
      STAY_AWAKE_PRESETS.map((p) => [p.label, p.seconds]),
      [
        ['15s', 15],
        ['45s', 45],
        ['2 min', 120],
        ['5 min', 300],
      ]
    )
  })

  it('matches known presets and returns custom otherwise', () => {
    assert.equal(matchStayAwakePreset(15), '15s')
    assert.equal(matchStayAwakePreset(45), '45s')
    assert.equal(matchStayAwakePreset(120), '2m')
    assert.equal(matchStayAwakePreset(300), '5m')
    assert.equal(matchStayAwakePreset(90), 'custom')
    assert.equal(matchStayAwakePreset(5), 'custom')
  })
})

describe('BRIGHTNESS_COMFORT_PRESETS & matchBrightnessComfortPreset', () => {
  it('defines exact cozy, balanced, and brighter preset values', () => {
    assert.deepEqual(
      {
        min: BRIGHTNESS_COMFORT_PRESETS.cozy.minBrightness,
        max: BRIGHTNESS_COMFORT_PRESETS.cozy.maxBrightness,
        fade: BRIGHTNESS_COMFORT_PRESETS.cozy.wakeFadeDurationMs,
      },
      { min: 4, max: 70, fade: 1200 }
    )
    assert.deepEqual(
      {
        min: BRIGHTNESS_COMFORT_PRESETS.balanced.minBrightness,
        max: BRIGHTNESS_COMFORT_PRESETS.balanced.maxBrightness,
        fade: BRIGHTNESS_COMFORT_PRESETS.balanced.wakeFadeDurationMs,
      },
      { min: 8, max: 92, fade: 1000 }
    )
    assert.deepEqual(
      {
        min: BRIGHTNESS_COMFORT_PRESETS.brighter.minBrightness,
        max: BRIGHTNESS_COMFORT_PRESETS.brighter.maxBrightness,
        fade: BRIGHTNESS_COMFORT_PRESETS.brighter.wakeFadeDurationMs,
      },
      { min: 18, max: 100, fade: 700 }
    )
  })

  it('matches exact presets and returns custom when any value diverges', () => {
    assert.equal(
      matchBrightnessComfortPreset({ minBrightness: 4, maxBrightness: 70, wakeFadeDurationMs: 1200 }),
      'cozy'
    )
    assert.equal(
      matchBrightnessComfortPreset({ minBrightness: 8, maxBrightness: 92, wakeFadeDurationMs: 1000 }),
      'balanced'
    )
    assert.equal(
      matchBrightnessComfortPreset({ minBrightness: 18, maxBrightness: 100, wakeFadeDurationMs: 700 }),
      'brighter'
    )
    assert.equal(
      matchBrightnessComfortPreset({ minBrightness: 10, maxBrightness: 92, wakeFadeDurationMs: 1000 }),
      'custom'
    )
    assert.equal(
      matchBrightnessComfortPreset({ minBrightness: 8, maxBrightness: 92, wakeFadeDurationMs: 500 }),
      'custom'
    )
  })
})

describe('ROI_CONE_PRESETS & matchRoiPreset', () => {
  it('matches full, narrow, doorway presets and returns custom otherwise', () => {
    assert.equal(matchRoiPreset(ROI_CONE_PRESETS.full), 'full')
    assert.equal(matchRoiPreset(ROI_CONE_PRESETS.narrow), 'narrow')
    assert.equal(matchRoiPreset(ROI_CONE_PRESETS.doorway), 'doorway')
    assert.equal(
      matchRoiPreset({ roiWidth: 8, roiHeight: 16, roiOffsetX: -2, roiOffsetY: 0 }),
      'custom'
    )
    assert.equal(
      matchRoiPreset({ roiWidth: 12, roiHeight: 12, roiOffsetX: 0, roiOffsetY: 0 }),
      'custom'
    )
  })
})

describe('summary formatters', () => {
  it('formats wake distance in meters cleanly', () => {
    assert.equal(formatWakeDistanceMeters(200), '2.0 m')
    assert.equal(formatWakeDistanceMeters(50), '0.5 m')
    assert.equal(formatWakeDistanceMeters(125), '1.25 m')
    assert.equal(formatWakeDistanceMeters(350), '3.5 m')
  })

  it('formats grace seconds compactly', () => {
    assert.equal(formatGraceShort(15), '15s')
    assert.equal(formatGraceShort(45), '45s')
    assert.equal(formatGraceShort(90), '90s')
    assert.equal(formatGraceShort(120), '2 min')
    assert.equal(formatGraceShort(300), '5 min')
  })

  it('formats ROI summary for centered and offset cones', () => {
    assert.equal(
      formatRoiSummary({ roiWidth: 16, roiHeight: 16, roiOffsetX: 0, roiOffsetY: 0 }),
      '16×16 · Center'
    )
    assert.equal(
      formatRoiSummary({ roiWidth: 8, roiHeight: 16, roiOffsetX: 3, roiOffsetY: 0 }),
      '8×16 · (+3, 0)'
    )
    assert.equal(
      formatRoiSummary({ roiWidth: 8, roiHeight: 12, roiOffsetX: -2, roiOffsetY: 4 }),
      '8×12 · (-2, +4)'
    )
  })

  it('formats advanced drawer summary for auto and manual brightness', () => {
    assert.equal(
      formatAdvancedSummary({
        preWakeDistanceCm: 340,
        preWakeAbortMs: 2000,
        autoBrightnessEnabled: true,
        minBrightness: 8,
        maxBrightness: 92,
        manualBrightness: 45,
      }),
      'Pre-wake 340cm · 2.0s · 8–92%'
    )
    assert.equal(
      formatAdvancedSummary({
        preWakeDistanceCm: 350,
        preWakeAbortMs: 1500,
        autoBrightnessEnabled: false,
        minBrightness: 8,
        maxBrightness: 92,
        manualBrightness: 60,
      }),
      'Pre-wake 350cm · 1.5s · Manual 60%'
    )
  })
})
