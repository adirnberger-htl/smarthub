# Spec Delta

## MODIFIED Requirements

### Requirement: Token-authenticated ToF telemetry ingestion and piggybacked display command delivery
The backend system SHALL expose `POST /api/dev/tof` authenticated via a shared token header (`X-Tof-Token` matching the configured server `TOF_AGENT_TOKEN`) to accept live sensor telemetry (`distanceCm` as a finite number or `null`, `displayOn` boolean, optional sensor timestamp, and optional presence state fields `mode`, `state`, `graceRemainingS`, `appliedConfigVersion`), store only the latest sample in memory, and respond with the active dev SSE watcher count, the latest monotonic display command (`{ id, mode, displayOn }`), the current `routineActive` boolean, and the validated persisted presence `config`.

#### Scenario: Pi agent submits valid telemetry
- **WHEN** the Pi agent sends `POST /api/dev/tof` with a valid `X-Tof-Token` header and JSON payload `{ "distanceCm": 74.3, "displayOn": true, "mode": "auto", "state": "ACTIVE", "graceRemainingS": null }`
- **THEN** the backend updates its in-memory ToF state, notifies all active ToF SSE subscribers, and returns HTTP 200 with `{ "ok": true, "watchers": <count>, "command": { "id": <number>, "mode": "auto"|"manual", "displayOn": <boolean|null> }, "routineActive": <boolean>, "config": <PresenceConfig> }`

#### Scenario: Missing or invalid agent token
- **WHEN** a client sends `POST /api/dev/tof` with a missing or mismatched `X-Tof-Token` header, or when `TOF_AGENT_TOKEN` is not configured on the server
- **THEN** the backend rejects the request with HTTP 401 (invalid/missing token) or HTTP 503 (token unconfigured) without updating in-memory telemetry

#### Scenario: Malformed telemetry payload
- **WHEN** an authenticated Pi agent sends `POST /api/dev/tof` with a non-boolean `displayOn` or non-numeric non-null `distanceCm`
- **THEN** the backend responds with HTTP 400 and leaves the previous valid in-memory sample untouched

### Requirement: Authenticated manual MOSFET display command endpoint
The backend system SHALL expose an authenticated `POST /api/dev/tof/display` endpoint accepting either `{ "on": boolean }` (to enter `MANUAL` hold with the requested display state) or `{ "mode": "auto" }` (to resume automatic presence control), incrementing a monotonic in-memory `commandId`, broadcasting updated state to ToF SSE subscribers, and returning the queued command without blocking on hardware I/O.

#### Scenario: Authenticated user toggles display off
- **WHEN** an authenticated user sends `POST /api/dev/tof/display` with `{ "on": false }`
- **THEN** the backend increments `commandId`, sets `command` to `{ "id": <n>, "mode": "manual", "displayOn": false }`, broadcasts the pending command state over `GET /api/dev/tof/stream`, and returns HTTP 200 with the updated command object

#### Scenario: Authenticated user resumes auto presence mode
- **WHEN** an authenticated user sends `POST /api/dev/tof/display` with `{ "mode": "auto" }`
- **THEN** the backend increments `commandId`, sets `command` to `{ "id": <n>, "mode": "auto", "displayOn": null }`, broadcasts the updated state over `GET /api/dev/tof/stream`, and returns HTTP 200 with the updated command object

#### Scenario: Server starts with no manual override
- **WHEN** the backend process starts up before any `POST /api/dev/tof/display` call
- **THEN** the backend initializes `command` to `{ "id": 0, "mode": "auto", "displayOn": null }` so backend restarts do not override the Pi display state

#### Scenario: Invalid display command payload
- **WHEN** an authenticated user sends `POST /api/dev/tof/display` that neither provides boolean `on` nor `"mode": "auto"`
- **THEN** the backend responds with HTTP 400 without changing `commandId`

### Requirement: High-contrast ToF sensor and manual display control HUD card
The frontend developer overlay SHALL render a collapsible high-contrast `TOF & DISPLAY` HUD card stacked below the top-left `KNX ROUTER` card when developer mode is active, connecting to `GET /api/dev/tof/stream` only while developer mode is enabled and the tab is visible, displaying live distance in centimeters (or `OUT OF RANGE` when `distanceCm` is `null`, or `OFFLINE` when the last sample is older than 2 seconds), the live presence state pill (`SLEEPING`, `PRE_WAKE`, `ACTIVE`, `GRACE <N>s`, `ROUTINE`, `COOLDOWN`, or `MANUAL`), a simple `0–400 cm` range bar with `activeDistanceCm` and `preWakeDistanceCm` threshold tick marks (no backdrop blur or heavy CSS animations), a manual `DISPLAY: ON / OFF` toggle button, and an `AUTO` resume button when in `MANUAL` mode.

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
