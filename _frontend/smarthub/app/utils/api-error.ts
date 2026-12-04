export type ApiErrorKind = 'client' | 'server' | 'unreachable' | 'network'

export interface ApiErrorOptions {
  kind: ApiErrorKind
  status: number | null
  message: string
  code?: string
}

export class ApiError extends Error {
  readonly kind: ApiErrorKind
  readonly status: number | null
  readonly code?: string

  constructor({ kind, status, message, code }: ApiErrorOptions) {
    super(message)
    this.name = 'ApiError'
    this.kind = kind
    this.status = status
    if (code !== undefined) {
      this.code = code
    }
  }
}

export const API_ERROR_MESSAGES = {
  unreachable: 'Cannot reach server — please try again later',
  server: 'Server error — please try again later',
  network: 'Connection error — check your network and try again',
  clientFallback: 'Request failed — please try again',
  unexpected: 'Unexpected error — please try again later',
} as const

function extractStatus(error: Record<string, unknown>): number | null {
  if (typeof error.statusCode === 'number') return error.statusCode
  if (typeof error.status === 'number') return error.status
  const response = error.response
  if (response && typeof response === 'object' && typeof (response as Record<string, unknown>).status === 'number') {
    return (response as Record<string, unknown>).status as number
  }
  return null
}

function extractBodyFields(error: Record<string, unknown>): { message?: string; code?: string } {
  const data = error.data
  if (!data || typeof data !== 'object') return {}
  const record = data as Record<string, unknown>
  const message = typeof record.error === 'string' && record.error.trim().length > 0 ? record.error : undefined
  const code = typeof record.code === 'string' && record.code.trim().length > 0 ? record.code : undefined
  return { message, code }
}

function isNetworkFailure(error: unknown): boolean {
  if (error instanceof TypeError) return true
  if (error && typeof error === 'object') {
    const record = error as Record<string, unknown>
    if ('request' in record && !record.response) return true
    if (typeof record.message === 'string') {
      const msg = record.message.toLowerCase()
      if (
        msg.includes('failed to fetch') ||
        msg.includes('networkerror') ||
        msg.includes('fetch failed') ||
        msg.includes('load failed') ||
        msg.includes('network request failed') ||
        msg.includes('econnrefused') ||
        msg.includes('enotfound')
      ) {
        return true
      }
    }
  }
  return false
}

export function toApiError(error: unknown): ApiError {
  if (error instanceof ApiError) {
    return error
  }

  if (error && typeof error === 'object') {
    const record = error as Record<string, unknown>
    const status = extractStatus(record)
    const { message: dataError, code: dataCode } = extractBodyFields(record)

    if (
      dataCode === 'PROXY_UNREACHABLE' ||
      status === 502 ||
      status === 503 ||
      status === 504 ||
      (status === 500 && !dataError)
    ) {
      return new ApiError({
        kind: 'unreachable',
        status,
        code: dataCode,
        message: API_ERROR_MESSAGES.unreachable,
      })
    }

    if (status !== null && status >= 500) {
      return new ApiError({
        kind: 'server',
        status,
        code: dataCode,
        message: API_ERROR_MESSAGES.server,
      })
    }

    if (status !== null && status >= 400 && status < 500) {
      return new ApiError({
        kind: 'client',
        status,
        code: dataCode,
        message: dataError ?? API_ERROR_MESSAGES.clientFallback,
      })
    }

    if (status === null && dataError) {
      return new ApiError({
        kind: 'client',
        status: null,
        code: dataCode,
        message: dataError,
      })
    }
  }

  if (isNetworkFailure(error)) {
    return new ApiError({
      kind: 'network',
      status: null,
      message: API_ERROR_MESSAGES.network,
    })
  }

  return new ApiError({
    kind: 'server',
    status: null,
    message: API_ERROR_MESSAGES.unexpected,
  })
}
