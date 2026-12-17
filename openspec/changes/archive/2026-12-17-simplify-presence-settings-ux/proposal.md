# Proposal

## Why

The `Presence & Auto-Wake (ToF)` card in Settings currently exposes 14 raw hardware sliders at once (`Pre-Wake Abort Cutoff`, `Minimum OFF Cooldown`, `Width (SPADs)`, `Height (SPADs)`, `Aim X/Y`, `Min/Max Brightness`, etc.), making routine tuning intimidating and noisy. Abstracting everyday adjustments into a clean set of high-level controls that automatically derive the underlying hardware parameters — while tucking full engineering controls inside collapsed expandable drawers — makes the menu effortless to configure without sacrificing any power-user calibration capability.

## What Changes

- **Progressive Disclosure & Smart Auto-Coupling in `Display Wake & Brightness` (`presence-auto-wake-settings`):**
  - Replace the 14-slider flat list in `_frontend/smarthub/app/pages/settings.vue` with a concise primary view containing:
    - **Auto-Wake Display** toggle (`enabled`).
    - **Wake Distance** single slider (`50–350 cm`, displayed in meters like `2.0 m`) that sets `activeDistanceCm` and automatically adjusts `preWakeDistanceCm = min(400, activeDistanceCm + 140)` in the background.
    - **Stay Awake** one-tap preset chips (`15s`, `45s`, `2 min`, `5 min`, plus automatic `Custom (<N>s)` pill when tuned in Advanced) mapping to `graceSeconds`.
    - **Keep Awake During Routines** toggle (`routineWakeEnabled`).
    - **Brightness** mode toggle (`Auto (Room & Sun)` vs `Manual`):
      - In `Auto`: 3 one-tap **Comfort** presets (`Cozy` = `4–70%` / `1200 ms`, `Balanced` = `8–92%` / `1000 ms`, `Brighter` = `18–100%` / `700 ms`, plus `Custom` pill when exact values diverge).
      - In `Manual`: a single `0–100%` brightness slider (`manualBrightness`).
    - **Soft Wake Fade** toggle (`wakeFadeEnabled`).
  - Add two **collapsed-by-default** expandable drawers with live summary badges in their headers:
    - **`Fine-Tune Zones, Timing & Brightness`**: exposes raw sliders for `preWakeDistanceCm`, `preWakeAbortMs`, exact `graceSeconds`, `cooldownSeconds`, `wakeFadeDurationMs`, and exact `minBrightness` / `maxBrightness`.
    - **`Sensor Cone Aiming (SPAD ROI)`**: adds one-tap cone presets (`Full 16×16`, `Narrow Center 8×16`, `Aim Doorway 8×16 +3`) alongside the 4 SPAD sliders (`roiWidth`, `roiHeight`, `roiOffsetX`, `roiOffsetY`) and the 16×16 preview grid.
- **Zero Backend / Pi Breaking Changes:** All abstracted controls read and write the exact existing `PresenceSettings` fields (`PUT /api/settings`) — no backend or Pi agent changes required.

## Capabilities

### New Capabilities
<!-- None — frontend UX refinement of existing presence settings. -->

### Modified Capabilities
- `presence-auto-wake-settings`: Refine the Settings UI requirement from a flat 14-slider card to a progressive-disclosure `Display Wake & Brightness` card with smart background auto-coupling and collapsed-by-default Advanced & Sensor Cone Aiming drawers.

## Impact

- **Frontend (`_frontend/smarthub`):** Purely scoped to `_frontend/smarthub/app/pages/settings.vue` (and optional small pure helper/presets module for clean unit testing), preserving all existing `PresenceSettings` persistence and unrelated Settings redesign changes.
- **Backend / Pi:** Zero changes; existing `presence-config.ts` and `smarthub-tof-agent.py` receive the exact same validated `PresenceConfig` JSON.
- **Live Systems:** Rebuild/deploy `_frontend` to Proxmox `CT 100` (`smarthub-ct`) and verify simple view, preset auto-coupling, expandable drawers, and live persistence.
