# Spec Delta

## MODIFIED Requirements

### Requirement: Lightweight backend status diagnostic endpoint
The backend system SHALL expose an authenticated `GET /api/dev/status` endpoint that aggregates the current in-memory status of internal subsystems (KNX service connection state, CSA transit router readiness, cached weather service status, driving route provider status, Google Places API configuration, user Google auth connection, and the latest in-memory ToF sensor and display switch snapshot) without issuing outbound external network requests or consuming third-party API quotas.

#### Scenario: Authenticated client requests dev status
- **WHEN** an authenticated user sends `GET /api/dev/status`
- **THEN** the server returns HTTP 200 with a JSON payload containing the KNX router state, multicast IP, physical address, CSA graph readiness, Open-Meteo cached status, driving route provider status (provider name, key/fallback state, cached entries), Google Places configuration status, Google OAuth status, and the latest in-memory ToF/display snapshot (`connected`, `distanceCm`, `displayOn`, `updatedAt`)

#### Scenario: Unauthenticated request to dev status
- **WHEN** an unauthenticated client sends `GET /api/dev/status`
- **THEN** the server returns HTTP 401 Unauthorized

## ADDED Requirements

### Requirement: Token-authenticated ToF telemetry ingestion and piggybacked display command delivery
The backend system SHALL expose `POST /api/dev/tof` authenticated via a shared token header (`X-Tof-Token` matching the configured server `TOF_AGENT_TOKEN`) to accept live sensor telemetry (`distanceCm` as a finite number or `null`, `displayOn` boolean, and optional sensor timestamp), store only the latest sample in memory, and respond with the active dev SSE watcher count and the latest monotonic manual display command (`commandId` and `displayOn`).

#### Scenario: Pi agent submits valid telemetry
- **WHEN** the Pi agent sends `POST /api/dev/tof` with a valid `X-Tof-Token` header and JSON payload `{ "distanceCm": 74.3, "displayOn": true }`
- **THEN** the backend updates its in-memory ToF state, notifies all active ToF SSE subscribers, and returns HTTP 200 with `{ "ok": true, "watchers": <count>, "command": { "id": <number>, "displayOn": <boolean|null> } }`

#### Scenario: Missing or invalid agent token
- **WHEN** a client sends `POST /api/dev/tof` with a missing or mismatched `X-Tof-Token` header, or when `TOF_AGENT_TOKEN` is not configured on the server
- **THEN** the backend rejects the request with HTTP 401 (invalid/missing token) or HTTP 503 (token unconfigured) without updating in-memory telemetry

#### Scenario: Malformed telemetry payload
- **WHEN** an authenticated Pi agent sends `POST /api/dev/tof` with a non-boolean `displayOn` or non-numeric non-null `distanceCm`
- **THEN** the backend responds with HTTP 400 and leaves the previous valid in-memory sample untouched

### Requirement: Real-time ToF telemetry SSE stream
The backend system SHALL expose an authenticated `GET /api/dev/tof/stream` Server-Sent Events endpoint (`Content-Type: text/event-stream`, `Cache-Control: no-cache`, `X-Accel-Buffering: no`) that immediately sends the current `tof-state` snapshot on connect, streams live `tof-state` events whenever telemetry or manual command state changes, tracks the live active watcher count, and cleans up listeners on client disconnect.

#### Scenario: Authenticated dev overlay opens ToF SSE stream
- **WHEN** an authenticated client connects to `GET /api/dev/tof/stream`
- **THEN** the server increments the active watcher count, immediately emits a `tof-state` event with the current in-memory snapshot, and emits subsequent `tof-state` events as new readings arrive

#### Scenario: Client closes ToF SSE stream
- **WHEN** the client closes the `GET /api/dev/tof/stream` connection
- **THEN** the server removes its event listener, clears its keep-alive timer, and decrements the active watcher count

#### Scenario: Unauthenticated client connects to ToF SSE stream
- **WHEN** an unauthenticated client requests `GET /api/dev/tof/stream`
- **THEN** the server returns HTTP 401 Unauthorized

### Requirement: Authenticated manual MOSFET display command endpoint
The backend system SHALL expose an authenticated `POST /api/dev/tof/display` endpoint accepting `{ "on": boolean }` that increments a monotonic in-memory `commandId`, records the requested display state, broadcasts updated state to ToF SSE subscribers, and returns the queued command without blocking on hardware I/O.

#### Scenario: Authenticated user toggles display off
- **WHEN** an authenticated user sends `POST /api/dev/tof/display` with `{ "on": false }`
- **THEN** the backend increments `commandId`, sets `command.displayOn` to `false`, broadcasts the pending command state over `GET /api/dev/tof/stream`, and returns HTTP 200 with the updated command object

#### Scenario: Server starts with no manual override
- **WHEN** the backend process starts up before any `POST /api/dev/tof/display` call
- **THEN** the backend initializes `command` to `{ "id": 0, "displayOn": null }` so backend restarts do not override the Pi display state

#### Scenario: Invalid display command payload
- **WHEN** an authenticated user sends `POST /api/dev/tof/display` where `on` is not a boolean
- **THEN** the backend responds with HTTP 400 without changing `commandId`

### Requirement: High-contrast ToF sensor and manual display control HUD card
The frontend developer overlay SHALL render a collapsible high-contrast `TOF & DISPLAY` HUD card stacked below the top-left `KNX ROUTER` card when developer mode is active, connecting to `GET /api/dev/tof/stream` only while developer mode is enabled and the tab is visible, displaying live distance in centimeters (or `OUT OF RANGE` when `distanceCm` is `null`, or `OFFLINE` when the last sample is older than 2 seconds), a simple `0–400 cm` range bar without backdrop blur or heavy CSS animations, and a manual `DISPLAY: ON / OFF` toggle button backed by `POST /api/dev/tof/display`.

#### Scenario: Live distance streaming in dev overlay
- **WHEN** developer mode is enabled and the backend streams a fresh `tof-state` sample `{ "distanceCm": 82.4, "displayOn": true }`
- **THEN** the `TOF & DISPLAY` card displays `82.4 cm`, fills the `0–400 cm` bar proportionally, shows a live status badge, and displays the manual toggle button in the `ON` state

#### Scenario: Sensor reading out of range
- **WHEN** the backend streams a fresh `tof-state` sample with `distanceCm: null`
- **THEN** the `TOF & DISPLAY` card displays `OUT OF RANGE` while still showing the current display switch state and keeping the manual toggle enabled

#### Scenario: Pi agent offline or stale
- **WHEN** no ToF telemetry sample has been received within the last 2 seconds
- **THEN** the `TOF & DISPLAY` card displays an `OFFLINE` status badge and disables or warns on stale telemetry until a fresh sample arrives

#### Scenario: User clicks manual display toggle button
- **WHEN** the user clicks the manual `DISPLAY` toggle button in the `TOF & DISPLAY` card
- **THEN** the frontend sends `POST /api/dev/tof/display` with the inverted boolean state, shows a brief pending indicator until the Pi reports the updated `displayOn` state via SSE, and avoids colliding with the bottom-left settings button or bottom-right terminal
