import { API_ERROR_MESSAGES, toApiError } from './api-error.ts'

export type AuthErrorField = 'name' | 'email' | 'password' | 'general'

export interface AuthErrorResolution {
  field: AuthErrorField
  message: string
}

const RAW_HTTP_STRING_PATTERN = /^\[(GET|POST|PUT|DELETE|PATCH|HEAD|OPTIONS)\]\s+"|Internal Server Error|Bad Gateway|Service Unavailable|Gateway Timeout/i

const CLIENT_ERROR_MAP: Record<string, AuthErrorResolution> = {
  'Invalid credentials': {
    field: 'general',
    message: 'Email or password incorrect',
  },
  'Email already registered': {
    field: 'email',
    message: 'This email is already registered',
  },
  'Invalid email format': {
    field: 'email',
    message: 'Invalid email format',
  },
  'Missing required parameter: email': {
    field: 'email',
    message: 'Email is required',
  },
  'Password must be at least 8 characters': {
    field: 'password',
    message: 'Password must be at least 8 characters long',
  },
  'Missing required parameter: password': {
    field: 'password',
    message: 'Password is required',
  },
  'Missing required parameter: name': {
    field: 'name',
    message: 'Name is required',
  },
  'Internal server error': {
    field: 'general',
    message: API_ERROR_MESSAGES.server,
  },
}

export function mapAuthError(error: unknown): AuthErrorResolution {
  const apiError = toApiError(error)

  if (apiError.kind !== 'client') {
    return {
      field: 'general',
      message: apiError.message,
    }
  }

  const mapped = CLIENT_ERROR_MAP[apiError.message]
  if (mapped) {
    return mapped
  }

  if (apiError.message.startsWith('Missing required parameter')) {
    return {
      field: 'general',
      message: 'Please fill in all fields',
    }
  }

  if (RAW_HTTP_STRING_PATTERN.test(apiError.message)) {
    return {
      field: 'general',
      message: API_ERROR_MESSAGES.unexpected,
    }
  }

  return {
    field: 'general',
    message: apiError.message,
  }
}
