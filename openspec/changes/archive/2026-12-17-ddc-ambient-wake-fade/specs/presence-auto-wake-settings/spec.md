# Spec Delta

## MODIFIED Requirements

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
The frontend Settings page SHALL render a `Presence & Auto-Wake (ToF)` configuration card under `Dashboard & Display` allowing the user to enable/disable auto-wake, adjust active distance, pre-wake distance, pre-wake abort cutoff, grace delay, cooldown, routine wake toggle, SPAD ROI width/height and horizontal/vertical aim (`-6..+6`), wake fade-in toggle and duration (`0–2500 ms`), and auto ambient brightness toggle with min/max (or fixed manual) brightness sliders, saving changes via existing settings persistence without losing unrelated settings.

#### Scenario: User adjusts active distance and ROI aim in Settings
- **WHEN** the user modifies `activeDistanceCm` or `roiOffsetX` in Settings and saves
- **THEN** the frontend persists the updated `presence` object via `PUT /api/settings` and the live `TOF & DISPLAY` dev HUD reflects the updated zone threshold markers

#### Scenario: User adjusts wake fade and ambient brightness settings
- **WHEN** the user adjusts `wakeFadeDurationMs`, `autoBrightnessEnabled`, `minBrightness`, `maxBrightness`, or `manualBrightness` in Settings and saves
- **THEN** the frontend persists the updated values via `PUT /api/settings` and the Pi smoothly adjusts display brightness to the new target without requiring SSH
