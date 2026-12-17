# Tasks

## 1. Backend ToF Telemetry & Display Command Service

- [x] 1.1 Create `_backend/src/services/tof-service.ts` implementing the in-memory `TofTelemetryService` (`EventEmitter` singleton) with telemetry recording (`distanceCm: number | null`, `displayOn: boolean`, `updatedAt`), active SSE watcher counting, and monotonic display command state (`{ id: 0, displayOn: null }` at boot); verify unit tests for snapshot state, watcher increment/decrement, and command ID increments pass via `npm test` in `_backend`.
- [x] 1.2 Add `POST /api/dev/tof` (constant-time `X-Tof-Token` check against `process.env.TOF_AGENT_TOKEN`, returning `503` if unset, `401` if invalid, `400` on malformed payload, and `{ ok, watchers, command }` on `200`), `GET /api/dev/tof/stream` (`requireAuth`, SSE `tof-state` initial + live events, watcher tracking, cleanup on `close`), `POST /api/dev/tof/display` (`requireAuth`, `{ on: boolean }`), and include `tof` snapshot in `GET /api/dev/status` in `_backend/src/routers/dev.ts`; verify new route and SSE tests in `_backend/tests/dev-status.test.ts` pass via `npm test` in `_backend`.

## 2. Frontend Dev Overlay `TOF & DISPLAY` Card

- [x] 2.1 Add `TofStateDTO`, `fetchDevStatus` `tof` typing, `getDevTofStreamUrl`, and `setDevDisplayState` (`POST /api/dev/tof/display`) helpers to `_frontend/smarthub/app/composables/use-smarthub-api.ts`; verify TypeScript compilation passes (`npm run typecheck` or `npx nuxi typecheck` in `_frontend/smarthub`).
- [x] 2.2 Refactor top-left HUD positioning in `_frontend/smarthub/app/components/dev-status-overlay.vue` into a left-side vertical flex stack containing `KNX ROUTER` and a new collapsible `TOF & DISPLAY` card (no `backdrop-filter`, instant `0–400 cm` range bar, live `cm` / `OUT OF RANGE` / `OFFLINE` stale > 2s indicator, SSE lifecycle tied to dev overlay + tab visibility, and manual `DISPLAY: ON / OFF` button with pending state); verify frontend build succeeds (`npm run build` in `_frontend/smarthub`) and card never overlaps `settings-button.vue` or `LIVE TERMINAL`.

## 3. Raspberry Pi ToF & Display Agent

- [x] 3.1 Create `hardware/pi-tof-agent/smarthub-tof-agent.py` (using `adafruit_vl53l1x`, stdlib `urllib.request`, and `/usr/bin/pinctrl`) that defaults `GPIO 17` HIGH on startup, reads `VL53L1X` long-range distance with automatic I2C recovery, pushes telemetry to `POST /api/dev/tof` at ~150 ms when `watchers > 0` or ~1000 ms when idle, and applies monotonic `command.id` display toggles (resetting tracked ID on backend `id: 0` without toggling `GPIO 17`); verify Python syntax (`python3 -m py_compile hardware/pi-tof-agent/smarthub-tof-agent.py`) and unit tests for command-id / cadence / GPIO state parsing pass.
- [x] 3.2 Add `hardware/pi-tof-agent/smarthub-tof-agent.service` and `hardware/pi-tof-agent/smarthub-tof-agent.env.example`, and update `docs/presence-and-backlight-setup.md` with the unplugged Grove `VCC` note and `smarthub-tof-agent.service` setup/troubleshooting commands; verify systemd unit syntax (`systemd-analyze verify` or manual field check) and documentation accuracy.

## 4. Live Deployment & End-to-End Hardware Verification

- [x] 4.1 Provision a shared `TOF_AGENT_TOKEN` in `_backend/.env` (dev), server `.env` (the SmartHub server), and `/etc/default/smarthub-tof-agent` (`chmod 600` on `smarthub` Pi), deploy updated backend/frontend to the SmartHub server (or verify against local dev stack), and install/enable `smarthub-tof-agent.service` on `smarthub` Pi; verify `systemctl status smarthub-tof-agent` is active and receiving HTTP 200 responses.
- [x] 4.2 Verify end-to-end live behavior with dev mode enabled: live `VL53L1X` distance updates smoothly in the `TOF & DISPLAY` HUD card on both Pi kiosk and laptop browser, clicking `DISPLAY: OFF` turns the screen off silently within ~200 ms, clicking `DISPLAY: ON` turns it back on in crisp `1920x1080`, and rebooting the Pi powers the display ON automatically by default.
