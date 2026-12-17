# Proposal

## Why

SmartHub's Raspberry Pi 2B kiosk now streams live `VL53L1X` distance readings and supports manual `GPIO 17` MOSFET display toggling, and we have empirically verified on the `LH-F25B-CV1` display that a `2.0s` aborted pre-wake pulse produces zero backlight flash while a `4–5s` OFF cooldown ensures clean capacitor discharge and instant 1080p wake. We now need to build the automated distance wake-up and predictive pre-wake system with SmartHub Routine Wake and live Settings UI customization so thresholds, grace time, and SPAD ROI cone aiming can be tuned directly in the browser without SSHing into the Pi.

## What Changes

- **Settings UI & Backend Presence Config + Routine Wake (`presence-auto-wake-settings`):**
  - Add a validated `presence` configuration object persisted inside existing `user_settings.settings_json` (no SQLite schema migration), exposed in Settings (`_frontend/smarthub/app/pages/settings.vue`, under `Dashboard & Display`) with intuitive controls for:
    - Auto-wake enabled (`true`), Active Zone distance (`200 cm`), Pre-Wake Zone distance (`350 cm`), Pre-Wake abort cutoff (`2000 ms`), Grace delay (`45 s`), Min OFF cooldown (`5 s`, floor `3 s`), Keep awake during active routines (`true`), and SPAD ROI Width/Height (`4–16`) + Aim X/Y (`-6..+6`).
  - Add backend routine-active evaluation (`routineActive: boolean`) from SQLite `routines` + `routine_days` using `Europe/Berlin` local time (matching `dashboard.vue` weekday and overnight window semantics).
  - Return `{ routineActive, config }` alongside `{ ok, watchers, command }` in every `POST /api/dev/tof` response so config edits take effect on the Pi within ~1 second without SSH or service restarts.
- **Pi Local Predictive Presence State Machine (`pi-tof-display-agent`):**
  - Decouple local `VL53L1X` sampling (**~10 Hz / 100 ms** always) from outbound backend HTTP push (**~150 ms** while dev HUD open, **~1000 ms** idle, or immediate on state change).
  - Implement local presence state machine (`SLEEPING`, `PRE_WAKE`, `ACTIVE`, `GRACE`, `ROUTINE`, `COOLDOWN`, `MANUAL`) with 2-sample (~200 ms) wake debounce, flash-free `2.0s` pre-wake abort, enforced `>= 3s` (default `5s`) minimum OFF cooldown, startup in `GRACE` (display ON at reboot, then sleeps if empty), and `VL53L1X` `roi_xy`/`roi_center` translation from `(roiWidth, roiHeight, roiOffsetX, roiOffsetY)`.
  - Cache last synced `config` to local disk so Pi boots and runs offline identically if the SmartHub server is unavailable.
  - Support `MANUAL` hold vs `AUTO` mode commands from the backend so clicking the Dev HUD toggle does not fight the user's own presence.
- **Dev Status Overlay Upgrade (`dev-status-overlay`):**
  - Extend `POST /api/dev/tof` telemetry ingestion to accept optional presence telemetry (`mode`, `state`, `graceRemainingS`, `routineActive`, `appliedConfigVersion`) and stream it over `GET /api/dev/tof/stream`.
  - Extend `POST /api/dev/tof/display` to accept either `{ "on": boolean }` (enters `MANUAL` hold) or `{ "mode": "auto" }` (returns to automatic presence control).
  - Upgrade the `TOF & DISPLAY` HUD card in `dev-status-overlay.vue` with a live state pill (`SLEEPING`, `PRE_WAKE`, `ACTIVE`, `GRACE 38s`, `ROUTINE`, `COOLDOWN`, `MANUAL`), zone threshold tick marks (`activeDistanceCm` and `preWakeDistanceCm`) on the `0–400 cm` range bar, and an `AUTO` resume button next to `DISPLAY: ON / OFF`.

## Capabilities

### New Capabilities
- `presence-auto-wake-settings`: Persisted user settings UI and backend delivery of validated ToF presence zones, timing thresholds, SPAD ROI aiming, and live SmartHub `routineActive` state to the Raspberry Pi agent.

### Modified Capabilities
- `pi-tof-display-agent`: Upgrade Pi hardware agent to run a local 10 Hz predictive presence state machine (`SLEEPING`, `PRE_WAKE`, `ACTIVE`, `GRACE`, `ROUTINE`, `COOLDOWN`, `MANUAL`) with debounced wake, flash-free pre-wake abort, capacitor-safe cooldown, live SPAD ROI aiming, disk-cached settings, and `MANUAL`/`AUTO` mode switching.
- `dev-status-overlay`: Extend ToF telemetry ingestion/streaming, display control endpoint (`MANUAL` ON/OFF + `AUTO` resume), and `TOF & DISPLAY` dev HUD card with live state badges, grace countdown, zone tick marks, and `AUTO` button.

## Impact

- **Backend (`_backend`):** New presence config validation/normalization + routine-active evaluator helper (`_backend/src/services/presence-config.ts`), updates to `_backend/src/services/tof-service.ts`, `_backend/src/routers/dev.ts`, `_backend/src/routers/settings.ts` (if needed for sanitization), and unit tests in `_backend/tests/dev-status.test.ts`.
- **Frontend (`_frontend/smarthub`):** Add `PresenceSettings` types/defaults to `app/composables/use-settings.ts`, API helpers in `app/composables/use-smarthub-api.ts`, new `Presence & Auto-Wake` settings card surgically added inside `app/pages/settings.vue` (preserving existing uncommitted redesign changes), and upgraded `TOF & DISPLAY` card in `app/components/dev-status-overlay.vue`.
- **Raspberry Pi (`hardware/pi-tof-agent/`):** Upgrade `smarthub-tof-agent.py` (state machine, SPAD ROI mapper, config cache, 10 Hz local read / adaptive push), expand `test_agent.py`, update `smarthub-tof-agent.service` / `.env.example`, and update `docs/presence-and-backlight-setup.md`.
- **Live Systems:** Deploy updated backend/frontend to the SmartHub server and updated agent to `smarthub` Pi; verify live Settings sync, ROI update, pre-wake abort without flash, grace-to-sleep, routine wake, and `MANUAL`/`AUTO` toggle.
