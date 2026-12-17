# Tasks

## 1. Frontend Dev Server Port & Proxy Diagnostics

- [x] 1.1 Update `_frontend/smarthub/nuxt.config.ts` to set `devServer.port` to `3001`, resolve the Vite `/api` proxy target from `process.env.API_PROXY_TARGET || 'http://localhost:3000'`, and add a dev-only `configure(proxy)` error listener that logs method, request path, proxy target, error code, and an actionable hint to the dev terminal while returning a clean `502` JSON `{ error: 'Backend unreachable', code: 'PROXY_UNREACHABLE' }` when headers are not yet sent; verify `npm run build` in `_frontend/smarthub` succeeds and `nuxt.config.ts` type-checks cleanly.
- [x] 1.2 Verify Docker Compose compatibility by running `docker compose config` and `docker compose -f docker-compose.yaml -f docker-compose.dev.yaml config` to confirm the frontend container still passes `--port 3000` and resolves without validation errors.

## 2. Typed API Error Classification

- [x] 2.1 Create `_frontend/smarthub/app/utils/api-error.ts` exporting `ApiError` (`kind: 'client' | 'server' | 'unreachable' | 'network'`, `status: number | null`, `code?: string`) and `toApiError(error: unknown)` so structured JSON errors, proxy/5xx unreachable errors, offline network errors, and unknown thrown values are classified without leaking raw `ofetch` URL/status strings; verify by updating `_frontend/smarthub/app/composables/use-smarthub-api.ts` to use and re-export `ApiError` and `toApiError`.
- [x] 2.2 Add unit tests in `_frontend/smarthub/tests/api-error.test.ts` covering JSON 4xx errors, JSON 500 errors, `PROXY_UNREACHABLE` / 502 / 503 / non-JSON 500 proxy errors, network/offline failures, and unknown errors; verify `npm test` in `_frontend/smarthub` passes with all assertions green.

## 3. Login & Registration Error UX Cleanup

- [x] 3.1 Create `_frontend/smarthub/app/utils/auth-errors.ts` with pure helpers that map `ApiError` / backend auth messages into field-level vs. general human-readable errors (routing `Email already registered` to `email`, `Invalid email format` / missing email to `email`, password errors to `password`, missing name to `name`, and `unreachable` / `network` / `server` / `Invalid credentials` to `general` without exposing raw HTTP strings); add unit tests in `_frontend/smarthub/tests/auth-errors.test.ts` and verify `npm test` in `_frontend/smarthub` passes.
- [x] 3.2 Update `_frontend/smarthub/app/pages/login.vue` to use `auth-errors.ts`, render `errors.general` in a styled `role="alert"` banner, clear field and general errors on `@input`, and bind `:autocomplete="mode === 'register' ? 'new-password' : 'current-password'"` on the password input; verify `npm run build` in `_frontend/smarthub` succeeds with zero errors.

## 4. End-to-End Integration Check

- [x] 4.1 Verify local dev proxy behavior by starting `npm run dev` in `_frontend/smarthub` on port `3001`, confirming `/api/auth/login` prints detailed proxy diagnostics to the dev terminal when the backend is stopped while returning clean `502` JSON, and succeeds against the local backend on `:3000` when running.
