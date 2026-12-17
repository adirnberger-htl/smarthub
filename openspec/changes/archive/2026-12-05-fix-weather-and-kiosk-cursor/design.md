# Design

## Context

See `proposal.md` for motivation. Two independent runtime issues affect the Raspberry Pi 2B kiosk (`cage` + `chromium` on Wayland):
1. `_backend/src/repo/weather-repo.ts` filters Open-Meteo hourly entries to `forecast_days=1`, even hours only, between `viennaTime` and `endOfDay`, yielding `[]` from 22:01 to 23:59. `_frontend/smarthub/app/components/weather-widget.vue` fetches only on mount/location change and renders nothing when `currentWeather` is `null`.
2. Chromium under Wayland (`cage`) renders its own pointer surface via `wl_pointer.set_cursor`, ignoring the host's `XCURSOR_THEME=empty`.

## Goals / Non-Goals

**Goals:**
- Guarantee a non-empty, current-hour-anchored 24-hour forecast at all times of day without changing the `/api/weather/forecast` response schema.
- Keep weather data fresh on long-running kiosk sessions and avoid silent blank states.
- Hide the mouse cursor reliably across all pages and interactive elements when SmartHub runs in kiosk mode, while preserving normal cursors in regular desktop sessions.

**Non-Goals:**
- Changing the weather provider (remains Open-Meteo) or altering the `WeatherForecast` / `ForecastInterval` response shape.
- Adding idle-mouse-movement cursor auto-show (kiosk mode hides the cursor unconditionally when enabled; `?kiosk=0` restores it).
- Replacing the Pi compositor (`cage` + `chromium` remains unchanged).

## Decisions

### 1. Rolling 24-hour forecast window starting at current hour
- **Decision:** Request `forecast_days=2` from Open-Meteo and extract a pure helper (e.g. `selectForecastIntervals(hourly, now)`) that floors `now` (in `Europe/Vienna`) to the start of the current hour, selects every 2nd hour (`index % 2 === 0` relative to the current hour) across `[currentHour, currentHour + 24h]`.
- **Rationale:** Guarantees `forecasts[0]` is always the current hour (no 2-hour future lag and never empty after 22:00), keeps the existing 2-hour spacing (~12 intervals), and makes the filtering logic trivially unit-testable without hitting Open-Meteo.
- **Alternative considered:** Fetching Open-Meteo `current=...` alongside `hourly=...`. Rejected because it requires merging two different payload shapes when the hourly array already contains the exact current hour with all needed fields (`temperature_2m`, `apparent_temperature`, `weather_code`, `cloud_cover`, `wind_speed_10m`, `is_day`).

### 2. Periodic refresh & empty fallback in `weather-widget.vue`
- **Decision:** Add a 10-minute `setInterval` (matching backend `CACHE_TTL = 10 * 60 * 1000`) in `weather-widget.vue` that refreshes configured and active-destination weather without flashing the initial loading state when data is already displayed, cleared in `onUnmounted`. Add a final `v-else` block displaying `"Weather data unavailable"`.
- **Rationale:** Matches backend cache TTL so requests are fresh without hammering Open-Meteo, avoids jarring flicker on refresh, and eliminates silent blank cards.

### 3. App-level kiosk mode via `useKioskMode` + `html[data-kiosk="true"]`
- **Decision:** Create `_frontend/smarthub/app/composables/use-kiosk-mode.ts` that watches `route.query.kiosk`:
  - `'1'` / `'true'` → sets reactive `isKiosk = true` and persists `'1'` to `sessionStorage` (`smarthub_kiosk`).
  - `'0'` / `'false'` → sets `isKiosk = false` and removes the key from `sessionStorage`.
  - Otherwise (on client mount) → hydrates `isKiosk` from `sessionStorage`.
  Bind `'data-kiosk': computed(() => isKiosk.value ? 'true' : undefined)` in `app.vue`'s existing `useHead({ htmlAttrs })`, and add `html[data-kiosk="true"], html[data-kiosk="true"] * { cursor: none !important; }` to `_frontend/smarthub/app/assets/css/theme.css`.
- **Rationale:** When CSS computes `cursor: none`, Chromium natively calls `wl_pointer.set_cursor(NULL)` on Wayland — 100% reliable across `cage`, `labwc`, X11, and any future hardware. Using `sessionStorage` preserves kiosk mode across `/login` → `/` redirects without polluting every internal `<NuxtLink>`.
- **Alternative considered:** Switching Pi compositor from `cage` to `labwc`. Rejected as unnecessary OS-level churn when CSS `cursor: none` solves it portably in ~20 lines of code.

## Risks / Trade-offs

- **Timezone parsing in `weather-repo.ts`** → Open-Meteo returns naive ISO strings (`YYYY-MM-DDTHH:00`) in `Europe/Vienna` time. Comparing string/date representations using `Europe/Vienna` components (rather than relying on host local timezone `new Date(iso)` parsing) avoids off-by-one-hour drift if the server runs in UTC.
- **Pi URL update required** → Cursor hiding on the Pi activates once `/etc/default/smarthub-kiosk` is updated to `KIOSK_URL="http://localhost:3000?kiosk=1"` and `smarthub-kiosk` is restarted.
