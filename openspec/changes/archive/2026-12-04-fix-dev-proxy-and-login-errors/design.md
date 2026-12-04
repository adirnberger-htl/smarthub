# Design

## Context

See `proposal.md` for motivation. Key codebase constraints observed during exploration:

- `_frontend/smarthub/nuxt.config.ts` hardcodes `vite.server.proxy['/api'].target = 'http://backend:3000'` and omits `devServer.port` (defaulting to `3000`).
- `_backend/src/app.ts` listens on `process.env.PORT || 3000`.
- `docker-compose.yaml` and `docker-compose.dev.yaml` explicitly run `npm run dev -- --host 0.0.0.0 --port 3000` inside the frontend container and expose `${FRONTEND_PORT:-3001}:3000`.
- `_frontend/smarthub/app/composables/use-smarthub-api.ts` uses Nuxt's `$fetch` (`ofetch`). On non-JSON 5xx responses (such as Vite proxy errors), `error.data` is empty or non-JSON, so `toApiError()` falls through and returns the raw `FetchError` whose `.message` is `[POST] "/api/auth/register": 500 Internal Server Error`.
- `_frontend/smarthub/app/pages/login.vue` maps exact strings via `ERROR_TRANSLATIONS` and renders anything unmatched directly in `<p class="auth-error">`.
- Frontend unit tests live in `_frontend/smarthub/tests/*.test.ts` and run via `node --test tests/*.test.ts` (Node's native test runner with TypeScript support).

## Goals / Non-Goals

**Goals:**
- Make host-side `npm run dev` work out of the box against a local backend on `:3000` with zero port collision.
- Preserve 100% compatibility with Docker Compose (`docker-compose.yaml` and `docker-compose.dev.yaml`).
- Surface detailed proxy failure diagnostics exclusively in the Nuxt dev terminal.
- Guarantee that `login.vue` never displays raw `ofetch` / HTTP strings to end users, while clearly routing field-level vs. general errors.
- Keep error-classification and translation logic testable via pure functions under `node --test`.

**Non-Goals:**
- Changing backend auth endpoints, HTTP status codes, or JSON error formats in `_backend/src/routers/auth.ts`.
- Adding a global toast/notification system across all dashboard widgets (only `use-smarthub-api.ts` normalization and `login.vue` presentation are in scope).
- Exposing technical error details or debug toggles in the browser UI.

## Decisions

### 1. Default Nuxt `devServer.port` to `3001` and env-driven `API_PROXY_TARGET`
- **Choice**: Set `devServer: { port: 3001 }` and `const apiProxyTarget = process.env.API_PROXY_TARGET || 'http://localhost:3000'` in `_frontend/smarthub/nuxt.config.ts`.
- **Rationale**: Matches `FRONTEND_BASE_URL=http://localhost:3001` and `FRONTEND_PORT=3001` already documented in `.env.example`. Nuxt's CLI `--port 3000` flag in Docker Compose takes precedence over `devServer.port`, so containerized setups remain unchanged.
- **Alternative considered**: Changing backend default port to `3001` instead. Rejected because `.env.example`, `GOOGLE_OAUTH_REDIRECT_URI`, and `docker-compose.yaml` all standardize on backend `:3000` and frontend `:3001`.

### 2. Dev-only Vite proxy error diagnostics via `proxy.configure`
- **Choice**: Attach a `configure(proxy)` handler on `vite.server.proxy['/api']` listening to `proxy.on('error', (err, req, res) => ...)` that logs a structured multi-line diagnostic to `console.error` in the dev terminal (`method`, `url`, `target`, `err.code`, and a hint based on `ENOTFOUND` / `ECONNREFUSED`), then ensures a clean `502` JSON response `{ error: 'Backend unreachable', code: 'PROXY_UNREACHABLE' }` is sent if headers have not been sent yet.
- **Rationale**: `vite.server.proxy` only executes during `nuxt dev`, so diagnostics strictly stay in the dev terminal and never ship to production. Returning `502` with a stable marker also makes proxy failures cleanly distinguishable from genuine backend `500` errors without leaking raw `err.message` or hostnames to the browser.
- **Alternative considered**: Logging errors in browser `console.error` via `import.meta.dev`. Rejected because the user specifically wants detailed diagnostics in the dev terminal, not in the browser/UI.

### 3. Pure `ApiError` & `toApiError` helper module for testability
- **Choice**: Extract `ApiError` (`kind: 'client' | 'server' | 'unreachable' | 'network'`, `status: number | null`, `code?: string`, `message: string`) and `toApiError(error: unknown)` into a pure helper (e.g., `_frontend/smarthub/app/utils/api-error.ts`) re-exported/used by `use-smarthub-api.ts`, and similarly keep login error translation/routing in a pure helper (`_frontend/smarthub/app/utils/auth-errors.ts`) imported by `login.vue`.
- **Rationale**: `use-smarthub-api.ts` depends on Nuxt auto-imports (`useRuntimeConfig`, `$fetch`) which are unavailable in standalone `node --test`. Extracting pure error-mapping functions lets `npm test` directly verify every classification branch (JSON 4xx, JSON 500, non-JSON proxy 500/502/503, `PROXY_UNREACHABLE`, network `Failed to fetch`, unknown thrown values) without mocking Nuxt.
- **Classification rules**:
  - `code === 'PROXY_UNREACHABLE'` or status `502`/`503`/`504`, or status `500` with no JSON `error` string -> `kind: 'unreachable'`, safe message `'Cannot reach server — please try again later'`.
  - Status `500` with JSON `error` string -> `kind: 'server'`, safe message `'Server error — please try again later'`.
  - Status `400..499` with JSON `error` string -> `kind: 'client'`, preserves `data.error` for translation/field routing.
  - No HTTP status (e.g. `TypeError: Failed to fetch`, `FetchError` without `response`/`statusCode`) -> `kind: 'network'`, safe message `'Connection error — check your network and try again'`.
  - Fallback -> `kind: 'server'`, safe message `'Unexpected error — please try again later'`.

### 4. Login UI alert banner and field-level error routing
- **Choice**: Update `login.vue` to:
  - Route `Email already registered` (409) to `errors.email` alongside `Invalid email format` and `Missing required parameter: email`.
  - Render `errors.general` in a styled alert banner (soft red tint background, border, clear typography, `role="alert"`) positioned prominently above the submit button (or top of form) so it is immediately noticeable.
  - Clear the corresponding field error and `errors.general` on `@input` for each field.
  - Bind `:autocomplete="mode === 'register' ? 'new-password' : 'current-password'"` on the password input.

## Risks / Trade-offs

- **Proxy `res` already ended on error** → Check `!res.headersSent && !res.writableEnded` before writing the `502` JSON body in `proxy.on('error')` to avoid `ERR_HTTP_HEADERS_SENT`.
- **Existing callers of `useSmarthubApi()` checking `e instanceof Error`** → `ApiError` extends `Error`, preserving full backward compatibility with all existing `catch (e)` blocks across the app.
- **Docker Compose dev override using proxy** → `docker-compose.yaml` sets `NUXT_PUBLIC_API_BASE_URL=http://localhost:3000` (browser calls backend directly), so changing the Vite proxy default to `http://localhost:3000` does not break Docker; if a container ever needs the Vite proxy to hit `backend:3000`, `API_PROXY_TARGET=http://backend:3000` can be set in Compose env.
