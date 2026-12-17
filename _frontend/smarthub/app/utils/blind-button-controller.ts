export const BLIND_LONG_PRESS_MS = 400
export const BLIND_STEP_COOLDOWN_MS = 200
export const BLIND_MAX_BUFFERED_STEPS = 10
export const BLIND_EXTREME_MAX_RETRIES = 2

/**
 * When a tap burst targets an exact slat extreme (0% = 0° open, 100% = 90° closed)
 * and the blind is not already at that extreme, add conservative overdrive pulses
 * (+1 up to avoid lifting the curtain, +2 down onto the lower endstop) so the
 * extreme is reached reliably despite actuator backlash.
 */
export function computeBlindStepCount(
  direction: 'up' | 'down',
  baseSteps: number,
  targetAngle: number,
  realAngle: number
): number {
  const clampedBase = Math.max(1, Math.min(BLIND_MAX_BUFFERED_STEPS, Math.round(baseSteps)))
  if (direction === 'up' && targetAngle <= 0 && realAngle > 0) {
    return Math.min(BLIND_MAX_BUFFERED_STEPS, clampedBase + 1)
  }
  if (direction === 'down' && targetAngle >= 100 && realAngle < 100) {
    return Math.min(BLIND_MAX_BUFFERED_STEPS, clampedBase + 2)
  }
  return clampedBase
}

/**
 * After a blind burst settles on 0/1/71, if the user targeted an extreme (0% or 100%)
 * and real bus feedback still fell short due to backlash, compute a small finishing
 * step nudge (capped at BLIND_EXTREME_MAX_RETRIES).
 */
export function computeExtremeFinishNudge(
  targetAngle: number,
  realAngle: number,
  retriesUsed: number
): { direction: 'up' | 'down'; steps: number } | null {
  if (retriesUsed >= BLIND_EXTREME_MAX_RETRIES) return null
  if (targetAngle <= 0 && realAngle > 0) {
    const steps = Math.max(1, Math.min(3, Math.ceil(realAngle / 9.5)))
    return { direction: 'up', steps }
  }
  if (targetAngle >= 100 && realAngle < 100) {
    const remaining = 100 - realAngle
    const steps = Math.max(1, Math.min(4, Math.ceil(remaining / 9.5) + 1))
    return { direction: 'down', steps }
  }
  return null
}

export type LightKnobSlot = 'desk_brightness' | 'led_rgb' | 'led_brightness'

export const DEFAULT_LIGHT_KNOB_SLOTS: readonly LightKnobSlot[] = [
  'desk_brightness',
  'led_rgb',
  'led_brightness',
]

/**
 * Normalize persisted knob slot order from localStorage.
 * Automatically migrates legacy 4-slot arrays containing `blind_angle`
 * into the 3-slot light-only order.
 */
export function normalizeKnobSlotOrder(raw: unknown): LightKnobSlot[] {
  if (!Array.isArray(raw)) {
    return [...DEFAULT_LIGHT_KNOB_SLOTS]
  }
  const filtered = raw.filter((slot): slot is LightKnobSlot =>
    (DEFAULT_LIGHT_KNOB_SLOTS as readonly string[]).includes(String(slot))
  )
  const unique = Array.from(new Set(filtered))
  if (
    unique.length === DEFAULT_LIGHT_KNOB_SLOTS.length &&
    DEFAULT_LIGHT_KNOB_SLOTS.every((s) => unique.includes(s))
  ) {
    return unique
  }
  return [...DEFAULT_LIGHT_KNOB_SLOTS]
}

export interface BlindButtonControllerHost {
  longPressMs?: number
  stepCooldownMs?: number
  /** Fired immediately (0 ms) on keydown for instant press acknowledgment */
  onPressStart?: (direction: 'up' | 'down') => void
  /** Fired on keyup, long-press trigger, or blur cancel to clear press acknowledgment */
  onPressEnd?: () => void
  /** Fired immediately (0 ms) on every short-press release so the UI target preview updates right away */
  onTapPreview?: (direction: 'up' | 'down') => void
  /**
   * Fired immediately (0 ms) on the first tap with `steps: 1`, and automatically drains any rapid
   * follow-up taps queued during the actuator spacing gate (`stepCooldownMs`) or in-flight request.
   */
  onShortPress: (direction: 'up' | 'down', steps: number) => void | Promise<unknown>
  /** Fired once all dispatched & queued short-press steps have completed and cooldown has cleared */
  onQueueSettled?: () => void
  /** Fired immediately at `longPressMs` while held (full UP / DOWN move), cancelling any queued taps */
  onLongPress: (direction: 'up' | 'down') => void
}

export interface BlindButtonController {
  handleKeyDown: (direction: 'up' | 'down') => void
  handleKeyUp: (direction: 'up' | 'down') => void
  flushBufferedSteps: () => void
  cancelAll: () => void
  isHolding: (direction?: 'up' | 'down') => boolean
  isBusy: () => boolean
  getPendingSteps: () => number
}

/**
 * Leading-edge KNX wall-switch short/long press controller with actuator-safe follow-up queue:
 * - Keydown: fires `onPressStart` immediately (<16 ms visual ack) and starts `longPressMs` (400 ms) hold timer.
 * - Release before `longPressMs`: fires `onTapPreview` immediately (0 ms). If idle, dispatches step 1
 *   immediately (0 ms leading edge!). Rapid follow-up taps during the in-flight request or `stepCooldownMs`
 *   (200 ms actuator spacing gate) accumulate as signed `queuedSteps` and drain cleanly as one consolidated
 *   multi-step command once the gate clears.
 * - Hold >= `longPressMs`: discards any queued steps and fires `onLongPress` (full UP / DOWN) immediately.
 */
export function createBlindButtonController(
  host: BlindButtonControllerHost
): BlindButtonController {
  const longPressMs = host.longPressMs ?? BLIND_LONG_PRESS_MS
  const stepCooldownMs = host.stepCooldownMs ?? BLIND_STEP_COOLDOWN_MS

  let activeDir: 'up' | 'down' | null = null
  let holdTimer: ReturnType<typeof setTimeout> | null = null
  let longPressFired = false

  // Signed follow-up step accumulator: +1 = down (stepDown / close), -1 = up (stepUp / open)
  let queuedSteps = 0
  let dispatchInFlight = false
  let cooldownActive = false
  let cooldownTimer: ReturnType<typeof setTimeout> | null = null
  let generation = 0

  function clearHoldTimer() {
    if (holdTimer !== null) {
      clearTimeout(holdTimer)
      holdTimer = null
    }
  }

  function clearCooldownTimer() {
    if (cooldownTimer !== null) {
      clearTimeout(cooldownTimer)
      cooldownTimer = null
    }
    cooldownActive = false
  }

  function maybeDrainOrSettle(gen: number) {
    if (gen !== generation) return
    if (dispatchInFlight || cooldownActive || activeDir !== null) return

    if (queuedSteps !== 0) {
      const delta = queuedSteps
      queuedSteps = 0
      const dir: 'up' | 'down' = delta > 0 ? 'down' : 'up'
      const steps = Math.max(1, Math.min(BLIND_MAX_BUFFERED_STEPS, Math.abs(delta)))
      dispatchBurst(dir, steps, gen)
      return
    }

    host.onQueueSettled?.()
  }

  function dispatchBurst(direction: 'up' | 'down', steps: number, gen: number) {
    dispatchInFlight = true
    clearCooldownTimer()
    if (stepCooldownMs > 0) {
      cooldownActive = true
      cooldownTimer = setTimeout(() => {
        cooldownTimer = null
        cooldownActive = false
        maybeDrainOrSettle(gen)
      }, stepCooldownMs)
    }

    let result: void | Promise<unknown>
    try {
      result = host.onShortPress(direction, steps)
    } catch {
      dispatchInFlight = false
      maybeDrainOrSettle(gen)
      return
    }

    if (result && typeof (result as Promise<unknown>).then === 'function') {
      ;(result as Promise<unknown>)
        .catch(() => {})
        .finally(() => {
          if (gen !== generation) return
          dispatchInFlight = false
          maybeDrainOrSettle(gen)
        })
    } else {
      dispatchInFlight = false
      maybeDrainOrSettle(gen)
    }
  }

  function enqueueTapStep(direction: 'up' | 'down') {
    host.onTapPreview?.(direction)
    queuedSteps = Math.max(
      -BLIND_MAX_BUFFERED_STEPS,
      Math.min(BLIND_MAX_BUFFERED_STEPS, queuedSteps + (direction === 'down' ? 1 : -1))
    )
    maybeDrainOrSettle(generation)
  }

  function flushBufferedSteps() {
    if (queuedSteps === 0) return
    if (dispatchInFlight) return
    clearCooldownTimer()
    maybeDrainOrSettle(generation)
  }

  function handleKeyDown(direction: 'up' | 'down') {
    if (activeDir === direction) return

    clearHoldTimer()
    activeDir = direction
    longPressFired = false
    host.onPressStart?.(direction)

    holdTimer = setTimeout(() => {
      holdTimer = null
      if (activeDir !== direction) return
      longPressFired = true
      generation += 1
      clearCooldownTimer()
      dispatchInFlight = false
      queuedSteps = 0
      host.onPressEnd?.()
      host.onLongPress(direction)
    }, longPressMs)
  }

  function handleKeyUp(direction: 'up' | 'down') {
    if (activeDir !== direction) return
    clearHoldTimer()
    const firedLong = longPressFired
    activeDir = null
    longPressFired = false
    host.onPressEnd?.()
    if (!firedLong) {
      enqueueTapStep(direction)
    }
  }

  function cancelAll() {
    generation += 1
    clearHoldTimer()
    clearCooldownTimer()
    const wasHolding = activeDir !== null
    activeDir = null
    longPressFired = false
    dispatchInFlight = false
    queuedSteps = 0
    if (wasHolding) {
      host.onPressEnd?.()
    }
  }

  function isHolding(direction?: 'up' | 'down'): boolean {
    if (direction) return activeDir === direction
    return activeDir !== null
  }

  function isBusy(): boolean {
    return dispatchInFlight || cooldownActive || queuedSteps !== 0
  }

  function getPendingSteps(): number {
    return queuedSteps
  }

  return {
    handleKeyDown,
    handleKeyUp,
    flushBufferedSteps,
    cancelAll,
    isHolding,
    isBusy,
    getPendingSteps,
  }
}
