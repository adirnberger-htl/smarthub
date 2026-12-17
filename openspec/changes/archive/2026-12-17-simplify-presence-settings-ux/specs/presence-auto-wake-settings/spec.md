# Spec Delta

## MODIFIED Requirements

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
