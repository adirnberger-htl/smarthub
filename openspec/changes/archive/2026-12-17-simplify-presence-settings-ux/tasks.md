# Tasks

## 1. Pure Presence Presets & Auto-Coupling Helpers

- [x] 1.1 Create `_frontend/smarthub/app/utils/presence-presets.ts` implementing `derivePreWakeCm`, `STAY_AWAKE_PRESETS`, `BRIGHTNESS_COMFORT_PRESETS` (`cozy`, `balanced`, `brighter`), `ROI_CONE_PRESETS` (`full`, `narrow`, `doorway`), and matching/summary helpers (`matchStayAwakePreset`, `matchBrightnessComfortPreset`, `matchRoiPreset`), plus unit tests in `_frontend/smarthub/tests/presence-presets.test.ts` (or `npx tsx --test`); verify tests pass and `npx tsc --noEmit` in `_frontend/smarthub` has 0 errors.

## 2. Streamlined `Display Wake & Brightness` Card in `settings.vue`

- [x] 2.1 Refactor only the `.presence-settings-card` section and its helper handlers/styles in `_frontend/smarthub/app/pages/settings.vue` (leaving all unrelated uncommitted redesign changes completely untouched) into the progressive-disclosure `Display Wake & Brightness` layout: primary view (`Auto-Wake Display` toggle, single `Wake Distance` slider auto-updating `preWakeDistanceCm = min(400, active + 140)`, `Stay Awake` chips `15s` / `45s` / `2 min` / `5 min` + `Custom` badge, `Keep Awake During Routines` toggle, `Brightness` mode selector `Auto` with `Cozy` / `Balanced` / `Brighter` + `Custom` or `Manual` single slider, and `Soft Wake Fade` toggle) plus two collapsed-by-default drawers (`Fine-Tune Zones, Timing & Brightness` and `Sensor Cone Aiming (SPAD ROI)` with cone presets, 4 SPAD sliders, and 16×16 preview grid); verify `npx tsc --noEmit` and `npm run build` in `_frontend/smarthub` succeed.

## 3. Deploy & Verify Live Settings UI

- [x] 3.1 Deploy updated `_frontend` to Proxmox `CT 100` (`smarthub-ct:/opt/smarthub/`) via rsync + `docker compose up -d --build smarthub_frontend` (preserving `db/`, `data/`, `.env`), and verify `http://10.42.0.25/settings` serves HTTP 200 cleanly with the updated production bundle.
