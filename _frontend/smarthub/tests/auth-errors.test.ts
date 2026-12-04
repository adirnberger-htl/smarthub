import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { ApiError, API_ERROR_MESSAGES } from '../app/utils/api-error.ts'
import { mapAuthError } from '../app/utils/auth-errors.ts'

describe('mapAuthError', () => {
  it('routes Email already registered (409) to email field', () => {
    const err = new ApiError({ kind: 'client', status: 409, message: 'Email already registered' })
    assert.deepEqual(mapAuthError(err), {
      field: 'email',
      message: 'This email is already registered',
    })
  })

  it('routes email validation errors to email field', () => {
    assert.deepEqual(
      mapAuthError(new ApiError({ kind: 'client', status: 400, message: 'Invalid email format' })),
      { field: 'email', message: 'Invalid email format' }
    )
    assert.deepEqual(
      mapAuthError(new ApiError({ kind: 'client', status: 400, message: 'Missing required parameter: email' })),
      { field: 'email', message: 'Email is required' }
    )
  })

  it('routes password validation errors to password field', () => {
    assert.deepEqual(
      mapAuthError(new ApiError({ kind: 'client', status: 400, message: 'Password must be at least 8 characters' })),
      { field: 'password', message: 'Password must be at least 8 characters long' }
    )
    assert.deepEqual(
      mapAuthError(new ApiError({ kind: 'client', status: 400, message: 'Missing required parameter: password' })),
      { field: 'password', message: 'Password is required' }
    )
  })

  it('routes missing name to name field', () => {
    assert.deepEqual(
      mapAuthError(new ApiError({ kind: 'client', status: 400, message: 'Missing required parameter: name' })),
      { field: 'name', message: 'Name is required' }
    )
  })

  it('routes Invalid credentials (401) to general alert', () => {
    assert.deepEqual(
      mapAuthError(new ApiError({ kind: 'client', status: 401, message: 'Invalid credentials' })),
      { field: 'general', message: 'Email or password incorrect' }
    )
  })

  it('routes unreachable, network, and server errors to general alert without leaking HTTP details', () => {
    const unreachable = mapAuthError(
      new ApiError({ kind: 'unreachable', status: 502, code: 'PROXY_UNREACHABLE', message: API_ERROR_MESSAGES.unreachable })
    )
    assert.deepEqual(unreachable, { field: 'general', message: API_ERROR_MESSAGES.unreachable })

    const network = mapAuthError(
      new ApiError({ kind: 'network', status: null, message: API_ERROR_MESSAGES.network })
    )
    assert.deepEqual(network, { field: 'general', message: API_ERROR_MESSAGES.network })

    const server = mapAuthError(
      new ApiError({ kind: 'server', status: 500, message: API_ERROR_MESSAGES.server })
    )
    assert.deepEqual(server, { field: 'general', message: API_ERROR_MESSAGES.server })
  })

  it('sanitizes raw ofetch errors passed directly without leaking method, path, or status', () => {
    const rawFetchErr = Object.assign(
      new Error('[POST] "/api/auth/register": 500 Internal Server Error'),
      { statusCode: 500 }
    )
    const result = mapAuthError(rawFetchErr)
    assert.equal(result.field, 'general')
    assert.equal(result.message, API_ERROR_MESSAGES.unreachable)
    assert.ok(!result.message.includes('[POST]'))
    assert.ok(!result.message.includes('/api/auth/register'))
    assert.ok(!result.message.includes('500'))
  })

  it('handles unknown missing required parameter as general error', () => {
    const result = mapAuthError(
      new ApiError({ kind: 'client', status: 400, message: 'Missing required parameter: token' })
    )
    assert.deepEqual(result, { field: 'general', message: 'Please fill in all fields' })
  })
})
