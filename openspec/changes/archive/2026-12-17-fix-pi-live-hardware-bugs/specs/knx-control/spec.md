# Spec Delta

## MODIFIED Requirements

### Requirement: Light and Outlet Control (`KZ West`)
The system SHALL allow authenticated clients to control lights and outlets via `POST /api/devices/:id` accepting a unified `DeviceCommandDTO` (`{ on?: boolean, brightness?: number, rgb?: string }`), validating requested fields against the target device's `capabilities` and routing execution to the underlying protocol service (KNX DPT `1.001` for switching, DPT `5.004` raw `0..100` percentage for dimming on `0/0/96`, or LED controller).

#### Scenario: Switch ceiling light or outlet on/off
- **WHEN** an authenticated client sends `POST /api/devices/ceiling-light` with `{ "on": true }`
- **THEN** the system sends a 1-bit `GroupValue_Write` (`1`) to the device's KNX switch group address (`0/0/29`) and returns HTTP 200 with the updated `SmartDeviceDTO`

#### Scenario: Dim desk light
- **WHEN** an authenticated client sends `POST /api/devices/desk-light` with `{ "brightness": 75 }` or `{ "brightness": 5 }` (whether currently OFF or ON)
- **THEN** the system sends a 1-byte `GroupValue_Write` with raw integer value `75` or `5` (DPT `5.004`, unscaled `0..100`) to `0/0/96`, does NOT follow it with a `switchGA = ON` telegram on `0/0/95` that would recall 100% switch-on memory, and returns HTTP 200 with the updated `SmartDeviceDTO` (`on: true`, `brightness: 75` or `5`)

#### Scenario: Dim desk light to zero switches light off
- **WHEN** an authenticated client sends `POST /api/devices/desk-light` with `{ "brightness": 0 }` (or `{ "brightness": 0, "on": false }`)
- **THEN** the system sends raw `0` (DPT `5.004`) to `0/0/96` and `0` (DPT `1.001`) to `0/0/95`, and returns HTTP 200 with `on: false, brightness: 0`

#### Scenario: Decode incoming desk dimmer bus telegrams as raw 0 to 100
- **WHEN** a 1-byte telegram with value `40` arrives on `0/0/96`
- **THEN** the backend decodes `brightness: 40` (DPT `5.004`, clamped `0..100`) rather than scaling `40 / 255 * 100`

#### Scenario: Configure RGB color and brightness on room LEDs
- **WHEN** an authenticated client sends `POST /api/devices/room-leds` with `{ "rgb": "#00ff66", "brightness": 80 }`
- **THEN** the system updates the LED device state (`on: true`, `rgb: "#00ff66"`, `brightness: 80`), dispatches to the LED adapter, and returns HTTP 200 with the updated `SmartDeviceDTO`

#### Scenario: Invalid light ID or payload
- **WHEN** an authenticated client sends `POST /api/devices/unknown` or sends `{ "rgb": "#ff0000" }` to `ceiling-light` (which lacks `'rgb'` capability) or `{ "brightness": 150 }`
- **THEN** the system returns HTTP 404 for an unknown device ID or HTTP 400 for an unsupported capability or out-of-range value

### Requirement: Window Blind Control (`KZ West`)
The system SHALL allow authenticated clients to control individual (`blind-west`, `blind-south`) and combined (`blinds-all`) window blinds in `KZ West` via `POST /api/devices/:id` accepting `DeviceCommandDTO` with `blindAction` (`up`, `down`, `stop`, `stepUp`, `stepDown`), optional `steps` (`1..10`, default `1`, for `stepUp` / `stepDown`), or legacy `slatAngle` (`0` to `100`, calibrated to `~10.5%` per step), without fabricating unconfirmed bus positions or transmitting a telegram when the computed relative delta is zero.

#### Scenario: Move blind up or down
- **WHEN** an authenticated client sends `POST /api/devices/blinds-all` with `{ "blindAction": "up" }` or `{ "blindAction": "down" }`
- **THEN** the system sends a 1-bit `GroupValue_Write` (`0` for `up`, `1` for `down`, DPT `1.008`) to the device's move group address and returns HTTP 200 with the updated `SmartDeviceDTO`

#### Scenario: Stop or step blind slats
- **WHEN** an authenticated client sends `POST /api/devices/blinds-all` with `{ "blindAction": "stop" }`, `{ "blindAction": "stepUp", "steps": 3 }`, `{ "blindAction": "stepDown", "steps": 2 }`, or `{ "slatAngle": 60 }` (with non-zero delta)
- **THEN** the system sends the corresponding throttled 1-bit telegram(s) (`0` for `stepUp`/`stop`, `1` for `stepDown`, DPT `1.007`) to the step/stop group address (`0/1/36`) proportional to `steps` (or calibrated `round(|delta| / 10.5)` for `slatAngle`) without fabricating unconfirmed `slatPos` values in RAM, and returns HTTP 200 with the updated `SmartDeviceDTO`

#### Scenario: Zero-delta legacy slatAngle command is a no-op
- **WHEN** an authenticated client sends `POST /api/devices/blinds-all` with `{ "slatAngle": 0 }` while the current `slatAngle` is already `0`
- **THEN** the system does NOT transmit any `stepDown` or `stepUp` KNX telegram and returns HTTP 200 with the unchanged `SmartDeviceDTO`
