# dev-status-overlay Specification

## Purpose

Provides a developer diagnostic toggle in settings, lightweight local backend status reporting, and high-contrast corner HUD overlays displaying real-time KNX router connection status and upstream API health across all application views.

## Requirements

### Requirement: Developer diagnostic setting toggle
The system SHALL provide a developer diagnostics toggle in user settings, persisted in the user profile settings, that enables or disables the developer diagnostic HUD overlays across all application views.

#### Scenario: User toggles dev diagnostics on
- **WHEN** the user enables the developer diagnostics toggle in Settings
- **THEN** the preference is saved to user settings and the diagnostic overlays appear across all authenticated application routes (excluding `/login`)

#### Scenario: User toggles dev diagnostics off
- **WHEN** the user disables the developer diagnostics toggle in Settings
- **THEN** the preference is saved to user settings and the diagnostic overlays are immediately removed from all views

### Requirement: Lightweight backend status diagnostic endpoint
The backend system SHALL expose an authenticated `GET /api/dev/status` endpoint that aggregates the current in-memory status of internal subsystems (KNX service connection state, CSA transit router readiness, cached weather service status, driving route provider status, Google Places API configuration, user Google auth connection, and the latest in-memory ToF sensor and display switch snapshot) without issuing outbound external network requests or consuming third-party API quotas.

#### Scenario: Authenticated client requests dev status
- **WHEN** an authenticated user sends `GET /api/dev/status`
- **THEN** the server returns HTTP 200 with a JSON payload containing the KNX router state, multicast IP, physical address, CSA graph readiness, Open-Meteo cached status, driving route provider status (provider name, key/fallback state, cached entries), Google Places configuration status, Google OAuth status, and the latest in-memory ToF/display snapshot (`connected`, `distanceCm`, `displayOn`, `updatedAt`)

#### Scenario: Unauthenticated request to dev status
- **WHEN** an unauthenticated client sends `GET /api/dev/status`
- **THEN** the server returns HTTP 401 Unauthorized

### Requirement: Real-time KNX connection event broadcasting
The backend system SHALL emit an SSE event `knx-status` over the existing `/api/devices/events` stream whenever the KNX IP router connection transitions between connected, disconnected, or mock states, and upon initial client SSE handshake.

#### Scenario: KNX router disconnects
- **WHEN** the KNX multicast client detects a disconnect or socket error
- **THEN** the backend broadcasts a `knx-status` event with `connected: false` to all active SSE subscribers without delay

#### Scenario: KNX router connects
- **WHEN** the KNX multicast client establishes a connection to the multicast router
- **THEN** the backend broadcasts a `knx-status` event with `connected: true` and router connection metadata to all active SSE subscribers

### Requirement: High-contrast top-left KNX overlay
The frontend SHALL display a high-contrast HUD overlay in the top-left corner of the viewport when developer mode is active, showing the KNX router address (`224.0.23.12:3671`), physical address (`1.2.6`), connection status (`ONLINE`, `DISCONNECTED`, or `MOCK`), live SSE connection status, and time elapsed since the last received bus telegram.

#### Scenario: KNX is online and healthy
- **WHEN** the KNX service is connected and receiving telegrams
- **THEN** the top-left overlay renders the router IP and physical address with a neon green `#00FF66` status badge and active SSE indicator

#### Scenario: KNX disconnects
- **WHEN** the KNX service loses connection or encounters a bus failure
- **THEN** the top-left overlay immediately displays a high-contrast neon red `#FF0055` disconnected indicator

### Requirement: High-contrast top-right API services overlay
The frontend SHALL display a high-contrast HUD overlay in the top-right corner of the viewport when developer mode is active, showing the health status of backend subsystems and external APIs (Express server latency, CSA transit engine, car routing provider, Open-Meteo cache, Google Geocoding configuration, and Google OAuth).

#### Scenario: All API services healthy
- **WHEN** all API subsystems report successful states
- **THEN** each service is displayed with a neon green `#00FF66` indicator and current response or cached state timestamp

#### Scenario: Subsystem degraded or unconfigured
- **WHEN** an API key is missing or a service encounters an error
- **THEN** the affected service row renders with an amber `#FFD600` or red `#FF0055` badge detailing the status without blocking the UI

### Requirement: Viewport collision avoidance and compact collapse
The frontend diagnostic overlays SHALL provide a compact collapse toggle to minimize visual footprint, and SHALL automatically adjust top-right positioning on the `/settings` page to prevent overlapping the user profile button.

#### Scenario: Viewing settings page with overlay enabled
- **WHEN** the user navigates to `/settings` with dev diagnostics enabled
- **THEN** the top-right overlay shifts leftward or docks safely to maintain unobstructed access to the profile avatar button

#### Scenario: User collapses overlay
- **WHEN** the user clicks the minimize toggle on either HUD overlay
- **THEN** the overlay collapses into a single-line neon status pill badge showing key summary indicators

### Requirement: Low-traffic adaptive polling
The frontend diagnostics client SHALL poll `GET /api/dev/status` at a throttled interval of 15 seconds only when developer diagnostics are enabled, and SHALL pause polling when the browser tab becomes hidden.

#### Scenario: Browser tab becomes hidden
- **WHEN** the user switches tabs or minimizes the browser window
- **THEN** diagnostic polling intervals are paused until the tab becomes active again

### Requirement: Token-authenticated ToF telemetry ingestion and piggybacked display command delivery
The backend system SHALL expose `POST /api/dev/tof` authenticated via a shared token header (`X-Tof-Token` matching the configured server `TOF_AGENT_TOKEN`) to accept live sensor telemetry (`distanceCm` as a finite number or `null`, `displayOn` boolean, optional sensor timestamp, optional presence state fields `mode`, `state`, `graceRemainingS`, `appliedConfigVersion`, and optional `currentBrightness` `0..100` or `null`), store only the latest sample in memory, and respond with the active dev SSE watcher count, the latest monotonic display command (`{ id, mode, displayOn }`), the current `routineActive` boolean, the validated persisted presence `config`, and the computed `targetBrightness` and `ambient` breakdown.

#### Scenario: Pi agent submits valid telemetry
- **WHEN** the Pi agent sends `POST /api/dev/tof` with a valid `X-Tof-Token` header and JSON payload `{ "distanceCm": 74.3, "displayOn": true, "mode": "auto", "state": "ACTIVE", "graceRemainingS": null, "currentBrightness": 38 }`
- **THEN** the backend updates its in-memory ToF state, notifies all active ToF SSE subscribers, and returns HTTP 200 with `{ "ok": true, "watchers": <count>, "command": { "id": <number>, "mode": "auto"|"manual", "displayOn": <boolean|null> }, "routineActive": <boolean>, "config": <PresenceConfig>, "targetBrightness": <number>, "ambient": <AmbientBrightnessDTO> }`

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
The backend system SHALL expose an authenticated `POST /api/dev/tof/display` endpoint accepting either `{ "on": boolean }` (to enter `MANUAL` hold with the requested display state) or `{ "mode": "auto" }` (to resume automatic presence control), incrementing a monotonic in-memory `commandId`, broadcasting updated state to ToF SSE subscribers, and returning the queued command without blocking on hardware I/O.

#### Scenario: Authenticated user toggles display off
- **WHEN** an authenticated user sends `POST /api/dev/tof/display` with `{ "on": false }`
- **THEN** the backend increments `commandId`, sets `command` to `{ "id": <n>, "mode": "manual", "displayOn": false }`, broadcasts the pending command state over `GET /api/dev/tof/stream`, and returns HTTP 200 with the updated command object

#### Scenario: Authenticated user resumes auto presence mode
- **WHEN** an authenticated user sends `POST /api/dev/tof/display` with `{ "mode": "auto" }`
- **THEN** the backend increments `commandId`, sets `command` to `{ "id": <n>, "mode": "auto", "displayOn": null }`, broadcasts the pending command state over `GET /api/dev/tof/stream`, and returns HTTP 200 with the updated command object

#### Scenario: Server starts with no manual override
- **WHEN** the backend process starts up before any `POST /api/dev/tof/display` call
- **THEN** the backend initializes `command` to `{ "id": 0, "mode": "auto", "displayOn": null }` so backend restarts do not override the Pi display state

#### Scenario: Invalid display command payload
- **WHEN** an authenticated user sends `POST /api/dev/tof/display` that neither provides boolean `on` nor `"mode": "auto"`
- **THEN** the backend responds with HTTP 400 without changing `commandId`

### Requirement: High-contrast ToF sensor and manual display control HUD card
The frontend developer overlay SHALL render a collapsible high-contrast `TOF & DISPLAY` HUD card stacked below the top-left `KNX ROUTER` card when developer mode is active, connecting to `GET /api/dev/tof/stream` only while developer mode is enabled and the tab is visible, displaying live distance in centimeters (or `OUT OF RANGE` when `distanceCm` is `null`, or `OFFLINE` when the last sample is older than 2 seconds), the live presence state pill (`SLEEPING`, `PRE_WAKE`, `ACTIVE`, `GRACE <N>s`, `ROUTINE`, `COOLDOWN`, or `MANUAL`), a simple `0–400 cm` range bar with `activeDistanceCm` and `preWakeDistanceCm` threshold tick marks (no backdrop blur or heavy CSS animations), live display brightness and ambient daylight/light breakdown (`BRIGHTNESS` + `SUN` / `LIT`), a manual `DISPLAY: ON / OFF` toggle button, and an `AUTO` resume button when in `MANUAL` mode.

#### Scenario: Live distance streaming in dev overlay
- **WHEN** developer mode is enabled and the backend streams a fresh `tof-state` sample `{ "distanceCm": 82.4, "displayOn": true, "mode": "auto", "state": "ACTIVE" }`
- **THEN** the `TOF & DISPLAY` card displays `82.4 cm`, renders the `ACTIVE` state pill, renders the `0–400 cm` bar with `activeDistanceCm` and `preWakeDistanceCm` tick marks, and shows the display toggle in the `ON` state

#### Scenario: Sensor reading out of range
- **WHEN** the backend streams a fresh `tof-state` sample with `distanceCm: null`, `state: "GRACE"`, `graceRemainingS: 32`
- **THEN** the `TOF & DISPLAY` card displays `OUT OF RANGE`, shows `GRACE 32s`, and keeps manual controls enabled

#### Scenario: Pi agent offline or stale
- **WHEN** no ToF telemetry sample has been received within the last 2 seconds
- **THEN** the `TOF & DISPLAY` card displays an `OFFLINE` status badge and disables manual controls until a fresh sample arrives

#### Scenario: User clicks manual display toggle button
- **WHEN** the user clicks `DISPLAY: ON / OFF` in the `TOF & DISPLAY` card and then clicks the `AUTO` button
- **THEN** the first click sends `{ "on": <inverted> }` entering `MANUAL` hold and reveals/enables the `AUTO` button, and clicking `AUTO` sends `{ "mode": "auto" }` returning the Pi agent to automatic presence control without colliding with the bottom-left settings button or bottom-right terminal

#### Scenario: Live ambient brightness breakdown in dev overlay
- **WHEN** developer mode is enabled and the backend streams `currentBrightness: 42`, `targetBrightness: 74`, and `ambient: { mode: "auto", daylightScore: 0.35, artificialScore: 0.78 }`
- **THEN** the `TOF & DISPLAY` card displays the live brightness percentage (and target while gliding) plus the `SUN` and `LIT` ambient breakdown scores so lighting weights can be verified live

### Requirement: Backend log ring buffer and authenticated log stream endpoints
The backend system SHALL capture `console` output into a bounded in-memory ring buffer (default capacity 200 entries) and expose authenticated `GET /api/dev/logs` and `GET /api/dev/logs/stream` SSE endpoints supporting incremental catch-up via `since` query parameter or `Last-Event-ID` header.

#### Scenario: Authenticated client streams live backend logs
- **WHEN** an authenticated client connects to `GET /api/dev/logs/stream`
- **THEN** the server immediately emits a `log-backlog` SSE event with buffered entries and streams subsequent entries as `log-entry` SSE events with monotonic IDs, cleaning up listeners and keep-alive timers on disconnect

#### Scenario: Unauthenticated client requests backend logs
- **WHEN** an unauthenticated client sends `GET /api/dev/logs` or `GET /api/dev/logs/stream`
- **THEN** the server returns HTTP 401 Unauthorized

### Requirement: Collapsible bottom-right live terminal HUD card
The frontend developer overlay SHALL render a collapsible high-contrast `LIVE TERMINAL` HUD card in the bottom-right corner when developer mode is active, streaming backend logs via `GET /api/dev/logs/stream` with a 4-second `GET /api/dev/logs` polling fallback, and providing `PAUSE`/`RESUME` (with queued log counter badge while paused) and `CLR` controls.

#### Scenario: Pausing and resuming the live terminal viewer
- **WHEN** the user clicks `PAUSE` on the `LIVE TERMINAL` HUD card while new backend log entries arrive
- **THEN** the terminal freezes its displayed scroll output, increments the queued entry badge, and flushes queued entries when the user clicks `RESUME`
