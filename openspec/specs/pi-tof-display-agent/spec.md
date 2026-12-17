# pi-tof-display-agent Specification

## Purpose

Defines the Raspberry Pi hardware daemon that owns the Pololu `VL53L1X` Time-of-Flight sensor and Seeed Grove `CJQ4435` display MOSFET (`GPIO 17`), streams live distance and switch state to the SmartHub backend, and executes manual display ON/OFF commands without exposing inbound network ports on the Pi.

## Requirements

### Requirement: Default display power-on at agent startup
The Pi ToF display agent SHALL configure `GPIO 17` as an output driven HIGH (display ON) immediately upon service startup and initialize its presence state machine in `GRACE` mode (when auto-wake is enabled) so the kiosk display powers on automatically after a Pi reboot and transitions to `SLEEPING` after the configured grace window if nobody is present and no routine is active.

#### Scenario: Pi boots and starts smarthub-tof-agent service
- **WHEN** `smarthub-tof-agent.service` starts on the Raspberry Pi
- **THEN** the agent loads its cached or default presence config, drives `GPIO 17` HIGH via `pinctrl`, enters `GRACE`, and reports `displayOn: true` and `state: "GRACE"` in its telemetry payloads

### Requirement: Continuous VL53L1X reading with resilient recovery
The Pi ToF display agent SHALL read distance measurements in centimeters from the `VL53L1X` sensor on I2C bus 1 (`0x29`) in long-range mode (`0–400 cm`), report `null` when the target is out of range, and continue running with automatic I2C re-initialization if the sensor is temporarily disconnected or throws an I2C error.

#### Scenario: Valid distance measured
- **WHEN** `VL53L1X` reports a valid reading of `124.6 cm`
- **THEN** the agent publishes `distanceCm: 124.6` alongside the current real `GPIO 17` state

#### Scenario: Sensor disconnected or I2C read error
- **WHEN** reading `VL53L1X` raises an I2C error
- **THEN** the agent logs the error, keeps serving manual display commands via `GPIO 17`, reports `distanceCm: null`, and periodically retries initializing `VL53L1X` until it recovers

### Requirement: Adaptive-cadence outbound telemetry push
The Pi ToF display agent SHALL continuously sample `VL53L1X` locally at ~10 Hz (~100 ms loop) for low-latency presence detection, while adapting its outbound HTTP `POST /api/dev/tof` cadence using the `watchers` count returned by the backend: posting every ~150 ms while `watchers > 0`, dropping to ~1000 ms idle heartbeat when `watchers === 0`, and pushing immediately whenever the presence state or display power state changes, while retrying cleanly if the backend is temporarily unreachable.

#### Scenario: Dev overlay is watching
- **WHEN** the backend responds to `POST /api/dev/tof` with `"watchers": 1`
- **THEN** the agent posts telemetry updates every ~150 ms (~6–7 Hz) while continuing local ~10 Hz sensor evaluation

#### Scenario: No dev overlay is watching
- **WHEN** the backend responds to `POST /api/dev/tof` with `"watchers": 0`
- **THEN** the agent continues evaluating distance locally at ~10 Hz so pre-wake latency stays minimal, while throttling outbound HTTP POSTs to ~1000 ms (or immediately on a state transition)

#### Scenario: Backend temporarily unreachable
- **WHEN** `POST /api/dev/tof` fails due to network timeout or backend restart
- **THEN** the agent does not crash, continues running local presence auto-wake using its cached config, and retries backend pushes after a short backoff

### Requirement: Monotonic manual display command execution
The Pi ToF display agent SHALL inspect the `command` object (`{ id, mode, displayOn }`) returned by `POST /api/dev/tof` and apply commands only when `command.id` is greater than the last applied command ID: entering `MANUAL` hold (`GPIO 17` set to `command.displayOn`) when `mode === "manual"` and returning to `AUTO` presence control when `mode === "auto"`, while syncing the initial command ID on agent startup without toggling `GPIO 17` and resetting its tracker when backend restarts with `id === 0`.

#### Scenario: New manual OFF command received
- **WHEN** the backend response includes `{ "id": 3, "mode": "manual", "displayOn": false }` and the agent's last applied ID is `2`
- **THEN** the agent enters `MANUAL` mode, executes `pinctrl set 17 op dl`, records last applied ID `3`, and holds the display OFF regardless of nearby ToF readings until an `AUTO` or new `MANUAL` command arrives

#### Scenario: User resumes AUTO presence mode
- **WHEN** the backend response includes `{ "id": 4, "mode": "auto", "displayOn": null }` and the agent's last applied ID is `3`
- **THEN** the agent exits `MANUAL` mode, records last applied ID `4`, and resumes automatic presence state transitions

#### Scenario: Backend restarts and resets command ID to 0
- **WHEN** the backend restarts and returns `{ "id": 0, "mode": "auto", "displayOn": null }`
- **THEN** the agent resets its tracked `lastAppliedCommandId` to `0` without changing the current physical `GPIO 17` output state or current mode

#### Scenario: Manual SSH pinctrl override while agent is running
- **WHEN** an operator runs `pinctrl set 17 op dh` directly over SSH and no new state transition or `command.id` occurs
- **THEN** the agent reports the updated real hardware state (`pinctrl get 17`) in its telemetry payloads

### Requirement: Predictive presence auto-wake state machine
The Pi ToF display agent SHALL run a local state machine (`SLEEPING`, `PRE_WAKE`, `ACTIVE`, `GRACE`, `ROUTINE`, `COOLDOWN`, `MANUAL`) governed by the active presence config: waking into `PRE_WAKE` (`GPIO 17` ON) after 2 consecutive debounced readings in `(activeDistanceCm, preWakeDistanceCm]`, promoting to `ACTIVE` if distance enters `<= activeDistanceCm` within `preWakeAbortMs`, aborting back to `OFF` + `COOLDOWN` (`cooldownSeconds`, minimum 3s) before backlight illumination if `preWakeAbortMs` expires without reaching `activeDistanceCm`, holding `ACTIVE` while `<= activeDistanceCm`, counting down `GRACE` (`graceSeconds`) after departure before turning `OFF` + `COOLDOWN`, and holding `ROUTINE` (`GPIO 17` ON) whenever `routineWakeEnabled` and `routineActive` are both true.

#### Scenario: Person passes through pre-wake zone without approaching screen
- **WHEN** the display is `SLEEPING` and distance stays between `200 cm` and `350 cm` for 2 consecutive samples and never drops to `<= 200 cm` within `2000 ms`
- **THEN** the agent turns `GPIO 17` ON on entering `PRE_WAKE` and cuts `GPIO 17` OFF at `2000 ms` into `COOLDOWN` for `cooldownSeconds` so the screen stays dark without flashing

#### Scenario: Person approaches through pre-wake zone into active zone
- **WHEN** the agent is in `PRE_WAKE` and distance drops to `<= 200 cm` within `2000 ms`
- **THEN** the agent promotes directly to `ACTIVE` keeping `GPIO 17` ON so the screen lights up immediately on arrival

#### Scenario: Person leaves active zone and returns within grace delay
- **WHEN** the agent transitions from `ACTIVE` to `GRACE` and distance returns to `<= 200 cm` before `graceSeconds` elapses
- **THEN** the agent resets back to `ACTIVE` without turning the display OFF

#### Scenario: Grace delay expires with room empty
- **WHEN** the agent stays in `GRACE` for `graceSeconds` with distance `> activeDistanceCm` (or `null`) and `routineActive` false
- **THEN** the agent turns `GPIO 17` OFF, enters `COOLDOWN` for at least `3 s` (`cooldownSeconds`) to let HDMI board capacitors discharge, and then enters `SLEEPING`

#### Scenario: SmartHub routine becomes active while sleeping
- **WHEN** `routineWakeEnabled` is true and the backend reports `routineActive: true` while the agent is in `SLEEPING` (and not in `MANUAL` hold)
- **THEN** the agent turns `GPIO 17` ON and holds `ROUTINE` state until `routineActive` becomes false (at which point it transitions to `GRACE`)

#### Scenario: Auto-wake disabled in config
- **WHEN** `config.enabled` is false (and agent is not in `MANUAL` hold)
- **THEN** the agent keeps `GPIO 17` ON and does not automatically power off the display based on distance

### Requirement: SPAD ROI live configuration and disk caching
The Pi ToF display agent SHALL apply `roiWidth`, `roiHeight`, `roiOffsetX`, and `roiOffsetY` from the backend `config` to the `VL53L1X` sensor via `roi_xy` and `roi_center` (translating human-friendly `(offsetX, offsetY)` coordinates to the ST 16×16 SPAD center index), re-apply ROI live whenever ROI config changes without restarting the service, and persist the latest valid config to a local JSON cache file so offline boots retain user-tuned parameters.

#### Scenario: User updates ROI width and horizontal aim in Settings
- **WHEN** `POST /api/dev/tof` returns a `config` whose `roiWidth` or `roiOffsetX` differs from the applied ROI
- **THEN** the agent updates `VL53L1X` `roi_xy` and `roi_center`, persists the new config to its local cache file, and continues ranging without crashing

#### Scenario: Pi boots while SmartHub backend is offline
- **WHEN** `smarthub-tof-agent.service` starts and cannot reach the backend
- **THEN** the agent loads its cached config from disk and runs presence auto-wake and ROI settings using those persisted values

### Requirement: HDMI DDC/CI wake fade-in and runtime brightness gliding
The Pi ToF display agent SHALL control hardware display brightness via HDMI DDC/CI (`VCP 0x10` on `/dev/i2c-2` address `0x37`) without blocking local ~10 Hz ToF polling or disrupting `GPIO 17` if DDC/CI I2C calls fail:
- The DDC/CI controller SHALL scale logical brightness (`0..100%`) linearly onto the panel's verified non-wrapping hardware VCP range `0..max_raw` (default `max_raw = 38`, configurable via `TOF_DDC_MAX_RAW`, clamped `1..100`) on writes, reverse-scale hardware readbacks from `0..max_raw` back into logical `0..100%`, and deduplicate consecutive identical raw VCP writes (unless forced) to avoid redundant I2C traffic.
- Immediately before driving `GPIO 17` OFF for sleep or manual off (when `wakeFadeEnabled` is true), the agent SHALL write logical `0%` (raw `VCP 0x10 = 0`) so the display boots dark on the next power-on.
- Whenever `GPIO 17` transitions from OFF to ON and `wakeFadeEnabled` is true, the agent SHALL enforce logical `0%` (raw `0`) once DDC/CI becomes responsive (~1.0s), hold `0%` until backlight ignition (~2.35s after 12V ON), and then ramp logical brightness smoothly from `0%` to `targetBrightness` over `wakeFadeDurationMs` in ~50 ms non-blocking steps, cancelling immediately if `GPIO 17` turns OFF early (such as during an aborted `PRE_WAKE`).
- While the display is ON and not in a wake fade, the agent SHALL smoothly glide logical brightness toward `targetBrightness` whenever `|targetBrightness - currentBrightness| >= 3` (or immediately when `targetBrightness` reaches `0` or `100`), and report logical `currentBrightness` (`0..100`) in its `POST /api/dev/tof` telemetry payloads.

#### Scenario: Linear logical-to-raw DDC/CI brightness scaling prevents panel wraparound
- **WHEN** `TOF_DDC_MAX_RAW` is `38` (default) and the agent sets logical brightness to `0%`, `50%`, and `100%`
- **THEN** the DDC/CI controller writes raw `VCP 0x10` values `0`, `19`, and `38` respectively (never writing `39+` which wraps the `LH-F25B-CV1` backlight back to dark), and reports logical `currentBrightness` as `0`, `50`, and `100`

#### Scenario: Consecutive logical steps mapping to the same raw VCP value skip redundant I2C writes
- **WHEN** `TOF_DDC_MAX_RAW` is `38` and a fade steps through logical `50%` (raw `19`) followed by logical `51%` (raw `19`) without `force=True`
- **THEN** the DDC/CI controller writes raw `19` once on the bus, skips the duplicate I2C write for `51%`, and still updates logical state monotonically

#### Scenario: Display sleeps and wakes with smooth hardware fade
- **WHEN** the display turns OFF with `wakeFadeEnabled: true`, later turns ON into `ACTIVE` with `targetBrightness: 38` and `wakeFadeDurationMs: 1000`
- **THEN** the agent dims `VCP 0x10` to raw `0` before cutting 12V, holds `0` until ~2.35s after 12V ON, and smoothly ramps logical brightness from `0%` to `38%` (raw `0` to `14`) over ~1000 ms without triggering any OSD bar or wraparound flash

#### Scenario: Pre-wake aborts before backlight ignition
- **WHEN** the display turns ON into `PRE_WAKE` and aborts back to OFF at `2000 ms`
- **THEN** the agent cancels the scheduled wake fade before `2.35s` so `VCP 0x10` remains raw `0` and the panel stays completely dark with zero flash

#### Scenario: Room lighting changes while display is awake
- **WHEN** the display is awake at `currentBrightness: 10` and the backend updates `targetBrightness` to `74` after the ceiling light turns on
- **THEN** the agent glides logical brightness smoothly from `10%` to `74%` (raw `4` to `28`) and reports the updated logical `currentBrightness` in telemetry, while ignoring small `< 3` target fluctuations to avoid brightness hunting

#### Scenario: DDC/CI bus temporarily unavailable
- **WHEN** `/dev/i2c-2` raises an `OSError` during a DDC/CI write
- **THEN** the agent logs a rate-limited warning and continues running ToF presence detection and `GPIO 17` switching normally
