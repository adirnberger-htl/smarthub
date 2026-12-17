import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { resolveKioskMode } from '../app/composables/use-kiosk-mode.ts'

describe('resolveKioskMode', () => {
  it('enables kiosk mode and requests sessionStorage persistence for ?kiosk=1 or ?kiosk=true', () => {
    assert.deepEqual(resolveKioskMode('1', null), { active: true, persist: 'set' })
    assert.deepEqual(resolveKioskMode('true', null), { active: true, persist: 'set' })
    assert.deepEqual(resolveKioskMode(['1', '0'], null), { active: true, persist: 'set' })
  })

  it('disables kiosk mode and clears sessionStorage for ?kiosk=0 or ?kiosk=false', () => {
    assert.deepEqual(resolveKioskMode('0', '1'), { active: false, persist: 'clear' })
    assert.deepEqual(resolveKioskMode('false', '1'), { active: false, persist: 'clear' })
  })

  it('persists active kiosk mode from sessionStorage when query param is absent after navigation', () => {
    assert.deepEqual(resolveKioskMode(undefined, '1'), { active: true, persist: 'keep' })
    assert.deepEqual(resolveKioskMode(null, 'true'), { active: true, persist: 'keep' })
  })

  it('remains inactive in standard browser sessions with no query param and no stored state', () => {
    assert.deepEqual(resolveKioskMode(undefined, null), { active: false, persist: 'keep' })
    assert.deepEqual(resolveKioskMode('', null), { active: false, persist: 'keep' })
    assert.deepEqual(resolveKioskMode('invalid', null), { active: false, persist: 'keep' })
  })
})
