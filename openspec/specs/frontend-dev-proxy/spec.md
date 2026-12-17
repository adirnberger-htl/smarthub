# frontend-dev-proxy Specification

## Purpose

Ensures the SmartHub frontend development server runs without port collisions against the local backend, proxies `/api` requests cleanly in both host and container environments, and prints actionable diagnostics to the development terminal on proxy failures without leaking them to end users.

## Requirements

### Requirement: Frontend development server avoids port collision with local backend
The frontend development server SHALL default to port `3001` when started locally without an explicit port override, while continuing to honor explicit CLI `--port` flags used by containerized setups.

#### Scenario: Host developer starts frontend and backend locally
- **WHEN** the backend runs on its default port `3000` and a developer runs `npm run dev` in `_frontend/smarthub`
- **THEN** the frontend development server binds to `http://localhost:3001` without conflicting with the backend on port `3000`

#### Scenario: Containerized frontend specifies an explicit port
- **WHEN** the frontend development server is started with `--port 3000` (as in Docker Compose)
- **THEN** the server binds to port `3000` as requested by the CLI flag

### Requirement: Development API proxy target is environment-configurable and defaults to localhost
The frontend development server SHALL proxy `/api` requests to the URL configured in `API_PROXY_TARGET`, defaulting to `http://localhost:3000` when `API_PROXY_TARGET` is unset or empty.

#### Scenario: Local development without proxy environment override
- **WHEN** a developer runs the frontend locally with `API_PROXY_TARGET` unset and triggers a request to `/api/auth/login`
- **THEN** the development server forwards the request to `http://localhost:3000/api/auth/login`

#### Scenario: Custom proxy target configured via environment variable
- **WHEN** `API_PROXY_TARGET` is set (for example, `http://backend:3000`) and the development server receives a request to `/api/auth/login`
- **THEN** the development server forwards the request to `${API_PROXY_TARGET}/api/auth/login`

### Requirement: Proxy failures log actionable diagnostics to the dev terminal only
When forwarding an `/api` request fails during development (such as `ECONNREFUSED` or `ENOTFOUND`), the development server SHALL log the HTTP method, request path, configured proxy target, underlying error code, and an actionable troubleshooting hint to the development terminal, and SHALL NOT include raw proxy error details in the HTTP response body shown to browser users.

#### Scenario: Backend is not running during local development
- **WHEN** the browser sends `POST /api/auth/login` while nothing is listening on the configured proxy target
- **THEN** the development server terminal logs a diagnostic entry containing `POST /api/auth/login`, the proxy target URL, the error code (e.g., `ECONNREFUSED`), and a hint to verify the backend is running
- **AND** the HTTP error response does not expose raw stack traces or internal proxy diagnostics to the browser UI
