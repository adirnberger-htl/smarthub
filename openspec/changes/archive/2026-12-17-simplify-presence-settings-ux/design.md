# Design

## Context

See `proposal.md` for motivation. The existing `Presence & Auto-Wake (ToF)` card in `_frontend/smarthub/app/pages/settings.vue` (lines ~948–1265) already persists the full `PresenceSettings` object (`use-settings.ts` -> `PUT /api/settings`) cleanly to SQLite and syncs to the Pi agent. No backend or Pi protocol changes are needed; this is purely a frontend usability & progressive-disclosure redesign of that card.

## Goals / Non-Goals

**Goals:**
- Reduce cognitive load from 14 visible sliders to 5 intuitive everyday controls (`Auto-Wake`, `Wake Distance`, `Stay Awake`, `Routine Wake`, `Brightness Mode + Comfort/Level + Soft Fade`).
- Automatically derive smart companion parameters in the background (e.g., `Wake Distance` auto-sets `preWakeDistanceCm = min(400, active + 140)`, `Comfort` presets set `minBrightness`, `maxBrightness`, and `wakeFadeDurationMs`).
- Preserve 100% of power-user tuning inside 2 collapsed-by-default expandable drawers (`Fine-Tune Zones, Timing & Brightness` and `Sensor Cone Aiming (SPAD ROI)`), each displaying a live summary pill when collapsed.
- Keep edits strictly contained inside the `Presence` card + styles of `settings.vue` (plus a small pure helper file `_frontend/smarthub/app/utils/presence-presets.ts`) so unrelated uncommitted redesign edits in `settings.vue` remain completely untouched.

**Non-Goals:**
- Changing the `PresenceSettings` schema, backend clamping rules, or Pi agent behavior.
- Persisting drawer open/closed UI state in the database (local component refs starting collapsed `false` are ideal).

## Decisions

### 1. Pure Preset & Coupling Helper (`_frontend/smarthub/app/utils/presence-presets.ts`)
- **Decision:** Extract pure mapping/detection helpers so preset matching and background coupling are clean and testable:
  - `derivePreWakeCm(activeDistanceCm)`: `Math.min(400, Math.max(activeDistanceCm, Math.round(activeDistanceCm + 140)))` (keeps `activeDistanceCm <= preWakeDistanceCm <= 400`).
  - `STAY_AWAKE_PRESETS`: `[{ label: '15s', seconds: 15 }, { label: '45s', seconds: 45 }, { label: '2 min', seconds: 120 }, { label: '5 min', seconds: 300 }]`.
  - `BRIGHTNESS_COMFORT_PRESETS`:
    - `cozy`: `{ minBrightness: 4, maxBrightness: 70, wakeFadeDurationMs: 1200 }`
    - `balanced`: `{ minBrightness: 8, maxBrightness: 92, wakeFadeDurationMs: 1000 }`
    - `brighter`: `{ minBrightness: 18, maxBrightness: 100, wakeFadeDurationMs: 700 }`
  - `ROI_CONE_PRESETS`:
    - `full`: `{ label: 'Full Room (16×16)', roiWidth: 16, roiHeight: 16, roiOffsetX: 0, roiOffsetY: 0 }`
    - `narrow`: `{ label: 'Narrow Center (8×16)', roiWidth: 8, roiHeight: 16, roiOffsetX: 0, roiOffsetY: 0 }`
    - `doorway`: `{ label: 'Aim Doorway (8×16 +3)', roiWidth: 8, roiHeight: 16, roiOffsetX: 3, roiOffsetY: 0 }`
  - Matching helpers (`matchStayAwakePreset`, `matchBrightnessComfortPreset`, `matchRoiPreset`) return `'custom'` when user fine-tunes raw values in Advanced drawers.

### 2. Progressive Disclosure Drawers in `settings.vue`
- **Decision:** Replace the flat controls inside `.presence-settings-card` with:
  - Primary section (always visible; muted only for wake-related controls when `enabled === false`, while brightness controls stay active!).
  - Two clean collapsible accordion headers (`button` with chevron icon + title + live summary badge, e.g. `Pre-wake 340cm · 2.0s · 8–92%` and `16×16 · Center`), both defaulting to `false` (collapsed).
  - Compact segmented chip groups styled consistently with SmartHub's Light/Dark CSS variables (`--bg-elevated`, `--border-base`, `--color-primary`).

## Risks / Trade-offs

- **User tweaks `preWakeDistanceCm` manually in Advanced, then drags `Wake Distance` slider in simple view** → Dragging the simple `Wake Distance` slider intentionally re-couples `preWakeDistanceCm = min(400, active + 140)` (matching the helper caption "Auto-adjusts pre-wake zone"); tweaking `preWakeDistanceCm` inside Advanced only modifies `preWakeDistanceCm` without touching `activeDistanceCm`.
- **Uncommitted edits in `settings.vue`** → Edit ONLY the presence script block (lines ~325–430), presence template card (lines ~948–1265), and presence CSS rules; inspect exact line anchors before every edit.
