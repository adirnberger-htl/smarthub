# Spec Delta

## Purpose

Provides browser-editable presence auto-wake and SPAD ROI settings persisted in SmartHub user settings, plus backend evaluation of active SmartHub routines and live config delivery to the Raspberry Pi ToF display agent.

## ADDED Requirements

### Requirement: Persisted presence and SPAD ROI configuration in user settings
The system SHALL persist a `presence` configuration object inside `user_settings.settings_json` with validated defaults (`enabled: true`, `activeDistanceCm: 200`, `preWakeDistanceCm: 350`, `preWakeAbortMs: 2000`, `graceSeconds: 45`, `cooldownSeconds: 5`, `routineWakeEnabled: true`, `roiWidth: 16`, `roiHeight: 16`, `roiOffsetX: 0`, `roiOffsetY: 0`) and clamp out-of-range values to hardware-safe limits (`activeDistanceCm: 30..350`, `preWakeDistanceCm: activeDistanceCm..400`, `preWakeAbortMs: 1000..2500`, `graceSeconds: 5..300`, `cooldownSeconds: 3..30`, `roiWidth/roiHeight: 4..16`, `roiOffsetX/roiOffsetY: -6..6`).

#### Scenario: First read before user customizes presence settings
- **WHEN** an authenticated user or the backend reads presence settings and no `presence` object is stored yet
- **THEN** the system returns the complete default presence configuration without requiring a database schema migration

#### Scenario: User saves valid custom presence settings
- **WHEN** an authenticated user saves updated `presence` values via `PUT /api/settings`
- **THEN** the backend persists the clamped settings in `user_settings.settings_json`, updates the in-memory presence config version, and delivers the new config to the Pi on its next `POST /api/dev/tof` request

#### Scenario: User submits unsafe or out-of-bounds values
- **WHEN** a client submits `cooldownSeconds: 1` or `preWakeDistanceCm` smaller than `activeDistanceCm` or `roiWidth: 2`
- **THEN** the backend clamps `cooldownSeconds` to at least `3` (preventing display power-supply brown-out), clamps `preWakeDistanceCm >= activeDistanceCm`, and clamps `roiWidth` to `4..16`

### Requirement: Presence and Auto-Wake controls in Settings UI
The frontend Settings page SHALL render a `Presence & Auto-Wake (ToF)` configuration card under `Dashboard & Display` allowing the user to enable/disable auto-wake, adjust active distance, pre-wake distance, pre-wake abort cutoff, grace delay, cooldown, routine wake toggle, and SPAD ROI width/height and horizontal/vertical aim (`-6..+6`), saving changes via existing settings persistence without losing unrelated settings.

#### Scenario: User adjusts active distance and ROI aim in Settings
- **WHEN** the user modifies `activeDistanceCm` or `roiOffsetX` in Settings and saves
- **THEN** the frontend persists the updated `presence` object via `PUT /api/settings` and the live `TOF & DISPLAY` dev HUD reflects the updated zone threshold markers

### Requirement: Live SmartHub routine-active evaluation for display wake
The backend system SHALL evaluate whether any configured SmartHub routine in SQLite (`routines` and `routine_days`) for the kiosk user is currently active in local display timezone (`Europe/Berlin`, matching weekday and normal/overnight `start_time`..`end_time` windows) and include `routineActive: boolean` in every `POST /api/dev/tof` response.

#### Scenario: Current time falls inside a scheduled weekday routine
- **WHEN** a configured routine matches the current `Europe/Berlin` weekday and current `HH:MM` falls within `start_time..end_time`
- **THEN** `POST /api/dev/tof` returns `routineActive: true`

#### Scenario: Overnight routine spans midnight
- **WHEN** a routine has `start_time: "22:30"` and `end_time: "06:30"` and the current time is `01:15` on an active day
- **THEN** `POST /api/dev/tof` returns `routineActive: true`

#### Scenario: No routine is active
- **WHEN** no configured routine matches the current weekday and time
- **THEN** `POST /api/dev/tof` returns `routineActive: false`
