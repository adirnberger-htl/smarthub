import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  BLIND_EXTREME_MAX_RETRIES,
  BLIND_LONG_PRESS_MS,
  BLIND_STEP_COOLDOWN_MS,
  computeBlindStepCount,
  computeExtremeFinishNudge,
  createBlindButtonController,
  DEFAULT_LIGHT_KNOB_SLOTS,
  normalizeKnobSlotOrder,
} from '../app/utils/blind-button-controller.ts'

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

describe('Option B leading-edge blind queue, 3-slot light knob, and decluttered themed viewport', () => {
  it('uses 400ms long-press, 200ms actuator spacing gate, and 3 light-only knob slots', () => {
    assert.equal(BLIND_LONG_PRESS_MS, 400)
    assert.equal(BLIND_STEP_COOLDOWN_MS, 200)
    assert.deepEqual(DEFAULT_LIGHT_KNOB_SLOTS, ['desk_brightness', 'led_rgb', 'led_brightness'])
  })

  it('dispatches first single tap immediately (0ms leading edge) and fires onQueueSettled after cooldown', async () => {
    const events: string[] = []
    let settled = 0
    const ctrl = createBlindButtonController({
      longPressMs: 80,
      stepCooldownMs: 35,
      onPressStart: (dir) => events.push(`down:${dir}`),
      onPressEnd: () => events.push('up'),
      onTapPreview: (dir) => events.push(`preview:${dir}`),
      onShortPress: (dir, steps) => {
        events.push(`short:${dir}:${steps}`)
      },
      onQueueSettled: () => {
        settled += 1
      },
      onLongPress: (dir) => events.push(`long:${dir}`),
    })

    ctrl.handleKeyDown('up')
    assert.deepEqual(events, ['down:up'])
    await sleep(10)
    ctrl.handleKeyUp('up')

    // 0 ms leading-edge dispatch fired synchronously on release
    assert.deepEqual(events, ['down:up', 'up', 'preview:up', 'short:up:1'])
    assert.equal(ctrl.isBusy(), true)
    assert.equal(settled, 0)

    await sleep(50)
    assert.equal(ctrl.isBusy(), false)
    assert.equal(settled, 1)
  })

  it('dispatches tap 1 immediately and coalesces rapid 2nd & 3rd taps into one actuator-spaced follow-up burst', async () => {
    const dispatches: string[] = []
    let settled = 0
    const ctrl = createBlindButtonController({
      longPressMs: 120,
      stepCooldownMs: 45,
      onShortPress: async (dir, steps) => {
        dispatches.push(`${dir}:${steps}`)
        await sleep(20)
      },
      onQueueSettled: () => {
        settled += 1
      },
      onLongPress: (dir) => dispatches.push(`long:${dir}`),
    })

    // Tap 1 -> fires immediately at 0ms
    ctrl.handleKeyDown('down')
    ctrl.handleKeyUp('down')
    assert.deepEqual(dispatches, ['down:1'])

    // Rapid Tap 2 & Tap 3 during cooldown -> queued
    await sleep(12)
    ctrl.handleKeyDown('down')
    ctrl.handleKeyUp('down')
    await sleep(12)
    ctrl.handleKeyDown('down')
    ctrl.handleKeyUp('down')

    assert.deepEqual(dispatches, ['down:1'])
    assert.equal(ctrl.getPendingSteps(), 2)
    assert.equal(settled, 0)

    // After first cooldown + follow-up burst completes
    await sleep(120)
    assert.deepEqual(dispatches, ['down:1', 'down:2'])
    assert.equal(ctrl.getPendingSteps(), 0)
    assert.equal(ctrl.isBusy(), false)
    assert.equal(settled, 1)
  })

  it('cancels opposing follow-up taps queued during cooldown (net 0 follow-up sent)', async () => {
    const dispatches: string[] = []
    let settled = 0
    const ctrl = createBlindButtonController({
      longPressMs: 100,
      stepCooldownMs: 45,
      onShortPress: (dir, steps) => {
        dispatches.push(`${dir}:${steps}`)
      },
      onQueueSettled: () => {
        settled += 1
      },
      onLongPress: (dir) => dispatches.push(`long:${dir}`),
    })

    ctrl.handleKeyDown('down')
    ctrl.handleKeyUp('down')
    await sleep(8)
    ctrl.handleKeyDown('down')
    ctrl.handleKeyUp('down')
    await sleep(8)
    ctrl.handleKeyDown('up')
    ctrl.handleKeyUp('up')

    assert.equal(ctrl.getPendingSteps(), 0)
    await sleep(60)
    assert.deepEqual(dispatches, ['down:1'])
    assert.equal(settled, 1)
  })

  it('fires long-press full move at threshold while held and discards queued follow-up taps', async () => {
    const events: string[] = []
    let settled = 0
    const ctrl = createBlindButtonController({
      longPressMs: 45,
      stepCooldownMs: 60,
      onShortPress: (dir, steps) => events.push(`short:${dir}:${steps}`),
      onQueueSettled: () => {
        settled += 1
      },
      onLongPress: (dir) => events.push(`long:${dir}`),
    })

    // Tap 1 fires immediately, Tap 2 queues, then hold fires long-press discarding queue
    ctrl.handleKeyDown('down')
    ctrl.handleKeyUp('down')
    await sleep(8)
    ctrl.handleKeyDown('down')
    ctrl.handleKeyUp('down')
    await sleep(8)
    ctrl.handleKeyDown('down')
    ctrl.handleKeyDown('down') // repeat ignored
    await sleep(60)

    assert.deepEqual(events, ['short:down:1', 'long:down'])
    ctrl.handleKeyUp('down')
    await sleep(80)
    assert.deepEqual(events, ['short:down:1', 'long:down'])
    assert.equal(settled, 0)
    assert.equal(ctrl.isHolding(), false)
  })

  it('cancels pending hold and queued taps cleanly on blur', async () => {
    const events: string[] = []
    const ctrl = createBlindButtonController({
      longPressMs: 50,
      stepCooldownMs: 50,
      onShortPress: (dir, steps) => events.push(`short:${dir}:${steps}`),
      onLongPress: (dir) => events.push(`long:${dir}`),
    })

    ctrl.handleKeyDown('up')
    ctrl.handleKeyUp('up')
    ctrl.handleKeyDown('up')
    ctrl.handleKeyUp('up')
    ctrl.cancelAll()
    await sleep(70)
    assert.deepEqual(events, ['short:up:1'])
    assert.equal(ctrl.isBusy(), false)
  })

  it('migrates legacy 4-slot localStorage order containing blind_angle to 3 light slots', () => {
    assert.deepEqual(
      normalizeKnobSlotOrder(['blind_angle', 'led_rgb', 'desk_brightness', 'led_brightness']),
      ['led_rgb', 'desk_brightness', 'led_brightness']
    )
    assert.deepEqual(
      normalizeKnobSlotOrder(['led_brightness', 'led_rgb', 'desk_brightness']),
      ['led_brightness', 'led_rgb', 'desk_brightness']
    )
    assert.deepEqual(normalizeKnobSlotOrder(['invalid']), [
      'desk_brightness',
      'led_rgb',
      'led_brightness',
    ])
  })

  it('boosts steps and computes finishing nudges when targeting exact 0% or 100% extremes', () => {
    // Mid-range stays exact
    assert.equal(computeBlindStepCount('up', 2, 30, 50), 2)
    assert.equal(computeBlindStepCount('down', 2, 70, 50), 2)

    // Hitting extremes from non-extreme adds conservative overdrive (+1 up, +2 down)
    assert.equal(computeBlindStepCount('up', 1, 0, 12), 2)
    assert.equal(computeBlindStepCount('down', 1, 100, 88), 3)

    // Already at extreme -> no extra overdrive
    assert.equal(computeBlindStepCount('up', 1, 0, 0), 1)
    assert.equal(computeBlindStepCount('down', 1, 100, 100), 1)

    // Backlash finishing nudges stop once at extreme or retry cap reached
    assert.deepEqual(computeExtremeFinishNudge(0, 6, 0), { direction: 'up', steps: 1 })
    assert.deepEqual(computeExtremeFinishNudge(100, 92, 0), { direction: 'down', steps: 2 })
    assert.equal(computeExtremeFinishNudge(0, 0, 0), null)
    assert.equal(computeExtremeFinishNudge(100, 100, 0), null)
    assert.equal(computeExtremeFinishNudge(50, 42, 0), null)
    assert.equal(computeExtremeFinishNudge(0, 6, BLIND_EXTREME_MAX_RETRIES), null)
  })

  it('keeps blind-3d-viewport.vue free of Three.js WebGL, decluttered of light/lux pills, and theme-aware', () => {
    const here = path.dirname(fileURLToPath(import.meta.url))
    const viewportSrc = fs.readFileSync(
      path.resolve(here, '../app/components/blind-3d-viewport.vue'),
      'utf8'
    )
    assert.equal(viewportSrc.includes("from 'three'"), false)
    assert.equal(viewportSrc.includes('WebGLRenderer'), false)
    assert.equal(viewportSrc.includes('<svg'), true)
    assert.equal(viewportSrc.includes('var(--blind-vp-'), true)
    assert.equal(viewportSrc.includes('Lights OFF'), false)
    assert.equal(viewportSrc.includes('blind-3d-badges'), false)
  })
})
