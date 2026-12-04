# Proposal

## Why

Running the Nuxt frontend locally (`npm run dev`) fails on every `/api/*` request with `getaddrinfo ENOTFOUND backend` because the Vite dev proxy hardcodes the Docker-only hostname `http://backend:3000`, and both the frontend and backend default to port `3000`. When this or any non-JSON server/network error occurs, `use-smarthub-api.ts` leaks raw `ofetch` error strings (such as `[POST] "/api/auth/register": 500 Internal Server Error`) straight into the login UI instead of showing a clean user-facing message while keeping technical diagnostics in the dev terminal.

## What Changes

- Configure Nuxt's local dev server port to `3001` (matching `FRONTEND_BASE_URL` / `FRONTEND_PORT` in `.env.example` without overriding Docker's explicit `--port 3000` flag) so local frontend and backend (`:3000`) do not collide.
- Replace the hardcoded `http://backend:3000` Vite proxy target with an env-driven target (`API_PROXY_TARGET`, defaulting to `http://localhost:3000`).
- Add a dev-only Vite proxy error hook that logs structured diagnostics (method, path, proxy target, error code, and actionable hint) to the dev server terminal without exposing those details to end users.
- Introduce a typed `ApiError` in `use-smarthub-api.ts` that classifies failures (`unreachable`, `network`, `server`, `client`) and never leaks raw `ofetch` URL/status strings as user-facing error messages.
- Clean up `login.vue` error presentation and form ergonomics: styled alert banner for general errors (human-readable only), route `Email already registered` (409) to the email field, clear field errors on input edit, and set `autocomplete="new-password"` in register mode.

## Capabilities

### New Capabilities
- `frontend-dev-proxy`: Host-compatible Nuxt dev server port, env-configurable `/api` proxy target defaulting to `http://localhost:3000`, and dev-only terminal diagnostics on proxy failures.
- `auth-error-presentation`: Structured API error classification and clean, human-readable error display on the login/register page with field-level routing and no raw HTTP/fetch leaks.

### Modified Capabilities
<!-- No existing capability requirements are changing. -->

## Impact

- `_frontend/smarthub/nuxt.config.ts`: `devServer.port`, Vite `/api` proxy target and dev-only error logging hook.
- `_frontend/smarthub/app/composables/use-smarthub-api.ts`: `ApiError` class and updated `toApiError` mapping.
- `_frontend/smarthub/app/pages/login.vue`: Error classification handling, styled alert banner, field-level routing, clear-on-input, and register `autocomplete` attribute.
- `_frontend/smarthub/tests/`: Unit tests covering `toApiError` / `ApiError` classification and login error mapping helpers.
- Docker Compose (`docker-compose.yaml`, `docker-compose.dev.yaml`) remains compatible because containers explicitly pass `--port 3000` and `NUXT_PUBLIC_API_BASE_URL`.
