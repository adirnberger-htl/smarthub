# Spec Delta

## MODIFIED Requirements

### Requirement: Window Blind Control (`KZ West`)
The system SHALL allow authenticated clients to control individual (`blind-west`, `blind-south`) and combined (`blinds-all`) window blinds in `KZ West` via `POST /api/devices/:id` accepting `DeviceCommandDTO` with `blindAction` (`up`, `down`, `stop`, `stepUp`, `stepDown`), optional `steps` (`1..20`, default `1`, for `stepUp` / `stepDown`), or legacy `slatAngle` (`0` to `100`), without fabricating unconfirmed bus positions or transmitting a telegram when the computed relative delta is zero.

#### Scenario: Move blind up or down
- **WHEN** an authenticated client sends `POST /api/devices/blinds-all` with `{ "blindAction": "up" }` or `{ "blindAction": "down" }`
- **THEN** the system sends a 1-bit `GroupValue_Write` (`0` for `up`, `1` for `down`, DPT `1.008`) to the device's move group address and returns HTTP 200 with the updated `SmartDeviceDTO`

#### Scenario: Stop or step blind slats
- **WHEN** an authenticated client sends `POST /api/devices/blinds-all` with `{ "blindAction": "stop" }`, `{ "blindAction": "stepUp", "steps": 3 }`, `{ "blindAction": "stepDown", "steps": 2 }`, or `{ "slatAngle": 60 }` (with non-zero delta)
- **THEN** the system sends the corresponding throttled 1-bit telegram(s) (`0` for `stepUp`/`stop`, `1` for `stepDown`, DPT `1.007`) to the step/stop group address (`0/1/36`) proportional to `steps` without fabricating unconfirmed `slatPos` values in RAM, and returns HTTP 200 with the updated `SmartDeviceDTO`

#### Scenario: Zero-delta legacy slatAngle command is a no-op
- **WHEN** an authenticated client sends `POST /api/devices/blinds-all` with `{ "slatAngle": 0 }` while the current `slatAngle` is already `0`
- **THEN** the system does NOT transmit any `stepDown` or `stepUp` KNX telegram and returns HTTP 200 with the unchanged `SmartDeviceDTO`

### Requirement: Real-Time Bus State Synchronization via SSE
The system SHALL listen for incoming KNX `GroupValue_Write` and `GroupValue_Response` telegrams (ignoring self-originated multicast loopback indications whose source address matches `1.2.6`), decode 2-byte blind height/slat status telegrams (`0/1/64`, `0/1/65`, `0/1/70`, `0/1/71`) as KNX `DPT 9.xxx` floats (`0.00..100.00%`, falling back cleanly to 1-byte `DPT 5.001` `raw / 255 * 100` for 1-byte buffers), derive synchronized `blinds-all` `heightPos` and `slatAngle` from `blind-west` and `blind-south` bus states, issue spaced startup reads (`>= 250 ms` between blind status GAs) so the actuator responds reliably, and broadcast normalized `SmartDeviceDTO` (`device-state`) and `KnxEnvironmentDTO` (`environment-state`) updates to authenticated clients connected to `GET /api/devices/events`.

#### Scenario: Physical wall switch updates connected UI
- **WHEN** a physical wall switch or actuator transmits a `GroupValue_Write` on `0/0/55` (`KZ recht Decke Status`) or `0/1/71` (`Jal KZ rechts,west Lamellenpos. Status`)
- **THEN** the backend updates the cached device state (and synchronized `blinds-all` aggregate when a blind status updates) and pushes an SSE `device-state` event with the updated `SmartDeviceDTO` payload to all connected `GET /api/devices/events` clients

#### Scenario: KNX weather station telegram updates connected 3D blind simulation
- **WHEN** the KNX weather station transmits a telegram on `0/5/8` (`Elevation`), `0/5/12` (`Azimuth`), `0/5/13` (`HelligkeitSued_Lux`), `0/5/14` (`HelligkeitWest_Lux`), `0/5/16` (`Lux Süd`), `0/5/17` (`Lux West`), `0/5/19` (`HelligkeitMax_Lux`), `0/5/6` (`Niederschlag`), `0/5/7` (`Außentemperatur`), or `0/5/26` (`Globalstrahlung`)
- **THEN** the backend decodes and updates the cached `environment` telemetry and pushes an SSE `environment-state` event to all connected `GET /api/devices/events` clients

#### Scenario: Decode 2-byte DPT 9 blind status telegrams accurately
- **WHEN** actuator `1.2.2` transmits `0x1CE2` (2-byte `DPT 9` `100.00%`) or `0x14E2` (`50.00%`) on `0/1/70`, `0/1/71`, `0/1/64`, or `0/1/65`
- **THEN** the backend decodes `100` (for `0x1CE2`) and `50` (for `0x14E2`), updates the corresponding blind's `heightPos`/`slatAngle` and `blinds-all` aggregate, and feeds accurate blind openness into ambient brightness

#### Scenario: Ignore self-originated multicast loopback telegrams
- **WHEN** the backend writes a telegram on `0/1/36` as `1.2.6` and receives its own multicast loopback indication with `srcAddress === "1.2.6"`
- **THEN** the indication handler ignores it so outgoing commands do not clobber `lastAction` to `'stop'`
