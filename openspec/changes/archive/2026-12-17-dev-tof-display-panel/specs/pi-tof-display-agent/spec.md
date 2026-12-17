# Spec Delta

## Purpose

Defines the Raspberry Pi hardware daemon that owns the Pololu `VL53L1X` Time-of-Flight sensor and Seeed Grove `CJQ4435` display MOSFET (`GPIO 17`), streams live distance and switch state to the SmartHub backend, and executes manual display ON/OFF commands without exposing inbound network ports on the Pi.

## ADDED Requirements

### Requirement: Default display power-on at agent startup
The Pi ToF display agent SHALL configure `GPIO 17` as an output driven HIGH (display ON) immediately upon service startup so the kiosk display powers on automatically after a Pi reboot.

#### Scenario: Pi boots and starts smarthub-tof-agent service
- **WHEN** `smarthub-tof-agent.service` starts on the Raspberry Pi
- **THEN** the agent drives `GPIO 17` HIGH via `pinctrl` and reports `displayOn: true` in its telemetry payloads

### Requirement: Continuous VL53L1X reading with resilient recovery
The Pi ToF display agent SHALL read distance measurements in centimeters from the `VL53L1X` sensor on I2C bus 1 (`0x29`) in long-range mode (`0–400 cm`), report `null` when the target is out of range, and continue running with automatic I2C re-initialization if the sensor is temporarily disconnected or throws an I2C error.

#### Scenario: Valid distance measured
- **WHEN** `VL53L1X` reports a valid reading of `124.6 cm`
- **THEN** the agent publishes `distanceCm: 124.6` alongside the current real `GPIO 17` state

#### Scenario: Sensor disconnected or I2C read error
- **WHEN** reading `VL53L1X` raises an I2C error
- **THEN** the agent logs the error, keeps serving manual display commands via `GPIO 17`, reports `distanceCm: null`, and periodically retries initializing `VL53L1X` until it recovers

### Requirement: Adaptive-cadence outbound telemetry push
The Pi ToF display agent SHALL send telemetry via outbound HTTP `POST /api/dev/tof` with the configured `X-Tof-Token` header and adapt its reporting interval using the `watchers` count returned by the backend: posting at high cadence (`~5–10 Hz`) while `watchers > 0` and dropping to a low-traffic idle heartbeat (`~1 Hz`) when `watchers === 0`, while retrying cleanly if the backend is temporarily unreachable.

#### Scenario: Dev overlay is watching
- **WHEN** the backend responds to `POST /api/dev/tof` with `"watchers": 1`
- **THEN** the agent posts telemetry updates every ~150 ms (~6–7 Hz)

#### Scenario: No dev overlay is watching
- **WHEN** the backend responds to `POST /api/dev/tof` with `"watchers": 0`
- **THEN** the agent slows its POST interval to ~1000 ms (1 Hz) to minimize CPU and LAN overhead

#### Scenario: Backend temporarily unreachable
- **WHEN** `POST /api/dev/tof` fails due to network timeout or backend restart
- **THEN** the agent does not crash, leaves the current `GPIO 17` state unchanged, and retries after a short backoff

### Requirement: Monotonic manual display command execution
The Pi ToF display agent SHALL inspect the `command` object (`{ id, displayOn }`) returned by `POST /api/dev/tof` and execute `GPIO 17` switching (`pinctrl set 17 op dh` for `true`, `pinctrl set 17 op dl` for `false`) only when `command.id` is greater than the last applied command ID and `command.displayOn` is a boolean, while always reporting the real measured `GPIO 17` state (`pinctrl get 17`).

#### Scenario: New manual OFF command received
- **WHEN** the backend response includes `{ "id": 3, "displayOn": false }` and the agent's last applied ID is `2`
- **THEN** the agent executes `pinctrl set 17 op dl`, records last applied ID `3`, and reports `displayOn: false` on the next telemetry POST

#### Scenario: Backend restarts and resets command ID to 0
- **WHEN** the backend restarts and returns `{ "id": 0, "displayOn": null }`
- **THEN** the agent resets its tracked `lastAppliedCommandId` to `0` without changing the physical `GPIO 17` output state

#### Scenario: Manual SSH pinctrl override while agent is running
- **WHEN** an operator runs `pinctrl set 17 op dh` directly over SSH and the backend `command.id` has not changed
- **THEN** the agent does not overwrite `GPIO 17` and reports the updated real state `displayOn: true` to the backend
