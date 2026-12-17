# Proposal

## Why

On the always-on Raspberry Pi 2B kiosk, the weather widget renders as a blank card every night after 22:00 because `fetchWeatherForecastFromApi` only requests `forecast_days=1` and filters to future even hours on the current day (`forecasts: []`), and the widget never refreshes periodically or displays a fallback when no intervals are returned. Additionally, the mouse cursor remains visible in Wayland kiosk mode because Chromium renders its own cursor surface over `cage` even when `XCURSOR_THEME=empty` is set on the host.

## What Changes

- Update backend weather fetching (`_backend/src/repo/weather-repo.ts`) to request `forecast_days=2` and return a rolling 24-hour set of 2-hour forecast intervals starting from the current hour so `forecasts` is never empty after 22:00 and `forecasts[0]` reflects current conditions.
- Update the frontend weather widget (`_frontend/smarthub/app/components/weather-widget.vue`) to auto-refresh periodically (every 10 minutes) for always-on displays and render a clear fallback status when `forecasts` is empty.
- Add a frontend kiosk mode (`?kiosk=1` to enable, `?kiosk=0` to disable, persisted in `sessionStorage` across client-side route navigation) that applies `data-kiosk="true"` on `<html>` and hides the cursor globally via CSS (`cursor: none !important;`), causing Chromium to send `wl_pointer.set_cursor(NULL)` to Wayland.
- Document and apply the updated Pi kiosk URL (`http://localhost:3000?kiosk=1`) in `/etc/default/smarthub-kiosk` during implementation/verification.

## Capabilities

### New Capabilities
- `weather-forecast`: Rolling 24-hour weather forecast generation with no late-evening blackout, periodic widget refresh, and empty-forecast fallback rendering.
- `kiosk-cursor-hiding`: App-level kiosk mode triggered via `?kiosk=1` (persisted across route transitions) that hides the mouse cursor across all UI elements.

### Modified Capabilities
<!-- No existing specs cover weather forecast or kiosk cursor behavior. -->

## Impact

- Backend: `_backend/src/repo/weather-repo.ts` and new unit tests under `_backend/tests/`.
- Frontend: `_frontend/smarthub/app/components/weather-widget.vue`, `_frontend/smarthub/app/app.vue`, `_frontend/smarthub/app/assets/css/theme.css`, new composable `_frontend/smarthub/app/composables/use-kiosk-mode.ts`, and unit tests under `_frontend/smarthub/tests/`.
- Pi runtime config (post-code): `/etc/default/smarthub-kiosk` (`KIOSK_URL="http://localhost:3000?kiosk=1"`) + `smarthub-kiosk` service restart.
