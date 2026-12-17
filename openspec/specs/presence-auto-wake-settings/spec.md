# presence-auto-wake-settings Specification

## Purpose

Provides browser-editable presence auto-wake and SPAD ROI settings persisted in SmartHub user settings, plus backend evaluation of active SmartHub routines and live config delivery to the Raspberry Pi ToF display agent.

## Requirements

### Requirement: Persisted presence and SPAD ROI configuration in user settings
The system SHALL persist a `presence` configuration object inside `user_settings.settings_json` with validated defaults (`enabled: true`, `activeDistanceCm: 200`, `preWakeDistanceCm: 350`, `preWakeAbortMs: 2000`, `graceSeconds: 45`, `cooldownSeconds: 5`, `routineWakeEnabled: true`, `roiWidth: 16`, `roiHeight: 16`, `roiOffsetX: 0`, `roiOffsetY: 0`, `wakeFadeEnabled: true`, `wakeFadeDurationMs: 1000`, `autoBrightnessEnabled: true`, `minBrightness: 8`, `maxBrightness: 92`, `manualBrightness: 45`) and clamp out-of-range values to hardware-safe limits (`activeDistanceCm: 30..350`, `preWakeDistanceCm: activeDistanceCm..400`, `preWakeAbortMs: 1000..2500`, `graceSeconds: 5..300`, `cooldownSeconds: 3..30`, `roiWidth/roiHeight: 4..16`, `roiOffsetX/roiOffsetY: -6..6`, `wakeFadeDurationMs: 0..2500`, `minBrightness: 0..80`, `maxBrightness: minBrightness..100`, `manualBrightness: 0..100`).

#### Scenario: First read before user customizes presence settings
- **WHEN** an authenticated user or the backend reads presence settings and no `presence` object is stored yet
- **THEN** the system returns the complete default presence configuration including wake-fade and brightness defaults without requiring a database schema migration

#### Scenario: User saves valid custom presence settings
- **WHEN** an authenticated user saves updated `presence` values via `PUT /api/settings`
- **THEN** the backend persists the clamped settings in `user_settings.settings_json`, updates the in-memory presence config version, and delivers the new config to the Pi on its next `POST /api/dev/tof` request

#### Scenario: User submits unsafe or out-of-bounds values
- **WHEN** a client submits `cooldownSeconds: 1`, `preWakeDistanceCm` smaller than `activeDistanceCm`, `roiWidth: 2`, or `maxBrightness` smaller than `minBrightness`
- **THEN** the backend clamps `cooldownSeconds` to at least `3`, clamps `preWakeDistanceCm >= activeDistanceCm`, clamps `roiWidth` to `4..16`, and clamps `maxBrightness >= minBrightness`

### Requirement: Presence and Auto-Wake controls in Settings UI
The frontend Settings page SHALL render a streamlined `Display Wake & Brightness` card under `Dashboard & Display` using progressive disclosure while persisting the complete `presence` object via `PUT /api/settings` without losing unrelated settings:
- The always-visible primary view SHALL provide: `Auto-Wake Display` toggle (`enabled`), a single `Wake Distance` slider (`activeDistanceCm`, auto-adjusting `preWakeDistanceCm = min(400, activeDistanceCm + 140)` in the background), `Stay Awake` preset chips (`15s`, `45s`, `2 min`, `5 min`, plus a `Custom` indicator when `graceSeconds` does not match a preset), `Keep Awake During Routines` toggle (`routineWakeEnabled`), a `Brightness` mode selector (`Auto (Room & Sun)` with `Cozy` / `Balanced` / `Brighter` comfort presets auto-adjusting `minBrightness`, `maxBrightness`, and `wakeFadeDurationMs`, or `Manual` with a single `manualBrightness` slider), and a `Soft Wake Fade` toggle (`wakeFadeEnabled`).
- Detailed engineering controls SHALL remain hidden inside two collapsed-by-default expandable drawers with compact summary pills: `Fine-Tune Zones, Timing & Brightness` (`preWakeDistanceCm`, `preWakeAbortMs`, exact `graceSeconds`, `cooldownSeconds`, `wakeFadeDurationMs`, `minBrightness`, `maxBrightness`) and `Sensor Cone Aiming (SPAD ROI)` (quick cone presets `Full 16×16`, `Narrow Center 8×16`, `Aim Doorway 8×16 +3`, the 4 SPAD sliders, and the 16×16 visual preview grid).

#### Scenario: User adjusts active distance and ROI aim in Settings
- **WHEN** the user adjusts `Wake Distance` in the primary view (or expands `Sensor Cone Aiming` and changes `roiOffsetX` / cone presets)
- **THEN** the frontend persists the updated `presence` object via `PUT /api/settings` (automatically updating `preWakeDistanceCm` to `min(400, activeDistanceCm + 140)` when `Wake Distance` changes) and the live `TOF & DISPLAY` dev HUD reflects the updated zone threshold markers

#### Scenario: User adjusts wake fade and ambient brightness settings
- **WHEN** the user selects a Brightness Comfort preset (`Cozy`, `Balanced`, or `Brighter`), switches between `Auto` and `Manual` brightness, toggles `Soft Wake Fade`, or expands `Fine-Tune Zones, Timing & Brightness` to adjust exact values
- **THEN** the frontend persists the updated `minBrightness`, `maxBrightness`, `wakeFadeDurationMs`, `manualBrightness`, `autoBrightnessEnabled`, or `wakeFadeEnabled` values via `PUT /api/settings` and the Pi smoothly adjusts display brightness without requiring SSH

#### Scenario: Default collapsed state keeps Settings uncluttered
- **WHEN** the user opens `/settings`
- **THEN** both `Fine-Tune Zones, Timing & Brightness` and `Sensor Cone Aiming (SPAD ROI)` drawers start collapsed with live summary pills showing active values, revealing raw engineering sliders only when explicitly expanded

#### Scenario: Stay Awake preset chips and custom indicator
- **WHEN** the user clicks `2 min` in `Stay Awake` chips, or sets `graceSeconds` to `90` inside the expanded fine-tune drawer
- **THEN** clicking `2 min` persists `graceSeconds: 120`, and setting `90` inside Advanced displays a `Custom (90s)` indicator in the primary view without losing the exact saved value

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
