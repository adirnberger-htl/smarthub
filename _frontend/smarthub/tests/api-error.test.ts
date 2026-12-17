import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { ApiError, API_ERROR_MESSAGES, toApiError } from '../app/utils/api-error.ts'

describe('toApiError & ApiError', () => {
  it('returns an existing ApiError unchanged', () => {
    const existing = new ApiError({
      kind: 'client',
      status: 401,
      message: 'Invalid credentials',
    })
    assert.strictEqual(toApiError(existing), existing)
    assert.ok(existing instanceof Error)
  })

  it('classifies structured JSON 4xx errors as client and preserves server message', () => {
    const fetchErr = Object.assign(
      new Error('[POST] "/api/auth/login": 401 Unauthorized'),
      {
        statusCode: 401,
        data: { error: 'Invalid credentials' },
      }
    )

    const result = toApiError(fetchErr)
    assert.ok(result instanceof ApiError)
    assert.equal(result.kind, 'client')
    assert.equal(result.status, 401)
    assert.equal(result.message, 'Invalid credentials')
  })

  it('classifies 409 duplicate email as client with preserved message', () => {
    const fetchErr = {
      status: 409,
      data: { error: 'Email already registered' },
      message: '[POST] "/api/auth/register": 409 Conflict',
    }

    const result = toApiError(fetchErr)
    assert.equal(result.kind, 'client')
    assert.equal(result.status, 409)
    assert.equal(result.message, 'Email already registered')
  })

  it('never leaks raw ofetch string on 4xx without JSON error field', () => {
    const fetchErr = Object.assign(
      new Error('[POST] "/api/auth/login": 400 Bad Request'),
      { statusCode: 400, data: 'Bad Request' }
    )

    const result = toApiError(fetchErr)
    assert.equal(result.kind, 'client')
    assert.equal(result.status, 400)
    assert.equal(result.message, API_ERROR_MESSAGES.clientFallback)
    assert.ok(!result.message.includes('/api/auth/login'))
  })

  it('classifies JSON 500 errors as server with safe message', () => {
    const fetchErr = Object.assign(
      new Error('[POST] "/api/auth/register": 500 Internal Server Error'),
      {
        statusCode: 500,
        data: { error: 'Internal server error' },
      }
    )

    const result = toApiError(fetchErr)
    assert.equal(result.kind, 'server')
    assert.equal(result.status, 500)
    assert.equal(result.message, API_ERROR_MESSAGES.server)
    assert.ok(!result.message.includes('[POST]'))
  })

  it('classifies PROXY_UNREACHABLE 502 responses as unreachable', () => {
    const fetchErr = Object.assign(
      new Error('[POST] "/api/auth/login": 502 Bad Gateway'),
      {
        statusCode: 502,
        data: { error: 'Backend unreachable', code: 'PROXY_UNREACHABLE' },
      }
    )

    const result = toApiError(fetchErr)
    assert.equal(result.kind, 'unreachable')
    assert.equal(result.status, 502)
    assert.equal(result.code, 'PROXY_UNREACHABLE')
    assert.equal(result.message, API_ERROR_MESSAGES.unreachable)
    assert.ok(!result.message.includes('502'))
  })

  it('classifies 502, 503, 504 without JSON error as unreachable', () => {
    for (const statusCode of [502, 503, 504]) {
      const fetchErr = Object.assign(
        new Error(`[POST] "/api/auth/login": ${statusCode} Gateway Error`),
        { statusCode, data: '' }
      )
      const result = toApiError(fetchErr)
      assert.equal(result.kind, 'unreachable')
      assert.equal(result.status, statusCode)
      assert.equal(result.message, API_ERROR_MESSAGES.unreachable)
      assert.ok(!result.message.includes('/api/auth/login'))
    }
  })

  it('classifies non-JSON 500 proxy errors as unreachable without leaking raw string', () => {
    const fetchErr = Object.assign(
      new Error('[POST] "/api/auth/register": 500 Internal Server Error'),
      {
        response: { status: 500 },
        data: undefined,
      }
    )

    const result = toApiError(fetchErr)
    assert.equal(result.kind, 'unreachable')
    assert.equal(result.status, 500)
    assert.equal(result.message, API_ERROR_MESSAGES.unreachable)
    assert.ok(!result.message.includes('500'))
    assert.ok(!result.message.includes('/api/auth/register'))
  })

  it('classifies browser network / offline failures as network', () => {
    const typeErr = new TypeError('Failed to fetch')
    const res1 = toApiError(typeErr)
    assert.equal(res1.kind, 'network')
    assert.equal(res1.status, null)
    assert.equal(res1.message, API_ERROR_MESSAGES.network)

    const ofetchOffline = Object.assign(
      new Error('[POST] "/api/auth/login": <no response> fetch failed'),
      { request: '/api/auth/login', response: undefined }
    )
    const res2 = toApiError(ofetchOffline)
    assert.equal(res2.kind, 'network')
    assert.equal(res2.status, null)
    assert.equal(res2.message, API_ERROR_MESSAGES.network)
    assert.ok(!res2.message.includes('/api/auth/login'))
  })

  it('classifies unknown thrown values as server with safe fallback message', () => {
    for (const value of [null, undefined, 'raw error string', 42, new Error('Unexpected internal bug')]) {
      const result = toApiError(value)
      assert.equal(result.kind, 'server')
      assert.equal(result.status, null)
      assert.equal(result.message, API_ERROR_MESSAGES.unexpected)
    }
  })
})
