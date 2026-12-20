import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { generateClientId } from '../app/utils/id.ts'

const UUID_V4_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

describe('generateClientId', () => {
  it('uses crypto.randomUUID when available in secure contexts', () => {
    const id = generateClientId({
      randomUUID: () => '11111111-2222-4333-8444-555555555555',
    })
    assert.equal(id, '11111111-2222-4333-8444-555555555555')
  })

  it('falls back to crypto.getRandomValues in non-secure HTTP contexts where randomUUID is undefined', () => {
    const id = generateClientId({
      randomUUID: undefined,
      getRandomValues: <T extends ArrayBufferView>(arr: T): T => {
        const bytes = new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength)
        for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 17 + 3) & 0xff
        return arr
      },
    })
    assert.match(id, UUID_V4_RE)
  })

  it('falls back safely when crypto is completely unavailable', () => {
    const id = generateClientId(undefined)
    assert.match(id, UUID_V4_RE)
  })

  it('does not leave raw crypto.randomUUID calls in routine creation or settings', () => {
    const useSettingsSrc = readFileSync(new URL('../app/composables/use-settings.ts', import.meta.url), 'utf8')
    const settingsVueSrc = readFileSync(new URL('../app/pages/settings.vue', import.meta.url), 'utf8')
    assert.ok(!useSettingsSrc.includes('crypto.randomUUID('), 'use-settings.ts must not call crypto.randomUUID directly')
    assert.ok(!settingsVueSrc.includes('crypto.randomUUID('), 'settings.vue must not call crypto.randomUUID directly')
  })
})
