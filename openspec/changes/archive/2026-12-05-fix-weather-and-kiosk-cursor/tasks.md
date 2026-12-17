# Tasks

## 1. Backend Weather Forecast Rolling 24h Window

- [x] 1.1 Update `_backend/src/repo/weather-repo.ts` to request `forecast_days: '2'` from Open-Meteo and extract a pure `selectForecastIntervals(hourly, now)` helper that floors `now` in `Europe/Vienna` time to the current hour and returns 2-hour intervals across the next 24 hours; verify with unit tests in `_backend/tests/weather-repo.test.ts` covering daytime (e.g. 14:15), late-night after 22:00 (e.g. 23:30 crossing midnight), and exact hour boundaries (`npx tsx --test tests/weather-repo.test.ts` passes).
- [x] 1.2 Add `_backend/tests/weather-repo.test.ts` to the `test` script in `_backend/package.json` and run `npm test` in `_backend` to verify all backend tests pass.

## 2. Frontend Weather Widget Refresh & Empty Fallback

- [x] 2.1 Update `_frontend/smarthub/app/components/weather-widget.vue` to add a 10-minute periodic refresh interval (cleaned up in `onUnmounted`) that refreshes configured and active-destination weather without hiding already-rendered data, and add a `v-else` fallback displaying `"Weather data unavailable"` when `forecasts` is empty; verify by running `npm run build` in `_frontend/smarthub` with zero TypeScript/build errors.

## 3. Frontend Kiosk Mode & Global Cursor Hiding

- [x] 3.1 Create `_frontend/smarthub/app/composables/use-kiosk-mode.ts` with pure helper `resolveKioskMode(queryValue, storedValue)` handling `?kiosk=1`/`?kiosk=0` and `sessionStorage` persistence (`smarthub_kiosk`), and verify with unit tests in `_frontend/smarthub/tests/kiosk-mode.test.ts` (`npm test` in `_frontend/smarthub` passes).
- [x] 3.2 Wire `useKioskMode()` into `_frontend/smarthub/app/app.vue` (`useHead({ htmlAttrs: { 'data-kiosk': ... } })`) and add `html[data-kiosk="true"], html[data-kiosk="true"] * { cursor: none !important; }` to `_frontend/smarthub/app/assets/css/theme.css`; verify `npm run build` in `_frontend/smarthub` succeeds cleanly.

## 4. Pi Kiosk Integration & Verification

- [x] 4.1 Update `/etc/default/smarthub-kiosk` on the Pi (`ssh <pi-host>`) to `KIOSK_URL="http://localhost:3000?kiosk=1"`, restart `smarthub-kiosk`, and verify `systemctl is-active smarthub-kiosk` returns `active` and `curl -s "http://localhost:3000/api/weather/forecast?place=Linz,+Austria"` from the Pi returns a non-empty `forecasts` array starting at the current hour.
- [x] 4.2 Update `docs/hardware-setup.md` with the new `?kiosk=1` URL in `/etc/default/smarthub-kiosk` and confirm `git check-ignore docs/hardware-setup.md` still ignores it.
