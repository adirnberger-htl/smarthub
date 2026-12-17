# Proposal

## Why

The Raspberry Pi 2B kiosk now has both the Pololu `VL53L1X` Time-of-Flight (ToF) distance sensor (`I2C 0x29`) and the Seeed Grove `CJQ4435` high-side 12V MOSFET (`GPIO 17`) wired and verified. Before building automated presence/pre-wake rules, we need a live distance readout and a manual display ON/OFF toggle directly inside the SmartHub developer overlay so we can calibrate sensor mounting, bed/doorway distances, and MOSFET switching from either the kiosk screen or a laptop browser without SSHing into the Pi.

## What Changes

- Add an in-memory ToF telemetry and manual display-command service to the SmartHub Express backend (`_backend`) exposing:
  - `POST /api/dev/tof` (token-authenticated via `X-Tof-Token`) for the Pi agent to report live distance and real `GPIO 17` state and receive `{ watchers, command }`.
  - `GET /api/dev/tof/stream` (`requireAuth`, SSE) to stream live ToF distance, display state, and staleness updates to open dev overlays.
  - `POST /api/dev/tof/display` (`requireAuth`) to queue a monotonic manual display ON/OFF command for the Pi agent.
  - Include the current in-memory ToF/display snapshot in `GET /api/dev/status`.
- Add a collapsible, high-contrast **`TOF & DISPLAY`** HUD card to `_frontend/smarthub/app/components/dev-status-overlay.vue`, stacked directly below the top-left `KNX ROUTER` card (avoiding the bottom-left settings hover zone and bottom-right terminal, with no `backdrop-filter` or heavy transitions for Pi 2B performance), displaying:
  - Live distance in centimeters (or `OUT OF RANGE` / `OFFLINE` when stale > 2s) and a simple `0–400 cm` range bar.
  - A manual **`DISPLAY: ON / OFF`** button showing confirmed `GPIO 17` state with brief pending feedback while waiting for Pi confirmation.
- Add a lightweight, version-controlled Raspberry Pi Python agent and systemd service (`hardware/pi-tof-agent/`) using the existing `~/tof-venv` and `pinctrl`:
  - Sets `GPIO 17` HIGH (display **ON**) by default on agent startup.
  - Reads `VL53L1X` distance and real `GPIO 17` state and posts to the backend at adaptive cadence (`~5–10 Hz` while dev watchers are connected, `~1 Hz` idle heartbeat).
  - Applies monotonic display ON/OFF commands from the backend response once per `commandId`, preserving compatibility with manual SSH `pinctrl` toggles.
- Explicit non-goals for this change: automated presence-based sleep/pre-wake state machine, SPAD ROI tuning UI, and SmartHub routine wake hooks (deferred to a follow-up change once physical calibration is complete).

## Capabilities

### New Capabilities
- `pi-tof-display-agent`: Raspberry Pi systemd hardware agent that owns the `VL53L1X` I2C sensor and `GPIO 17` MOSFET switch, defaults the display ON at startup, publishes live telemetry to the SmartHub backend at adaptive frequency, and executes monotonic manual display ON/OFF commands without requiring inbound network ports on the Pi.

### Modified Capabilities
- `dev-status-overlay`: Extend developer diagnostic HUD overlays and `/api/dev/*` endpoints with live ToF distance streaming, a collapsible `TOF & DISPLAY` card stacked below `KNX ROUTER`, and a manual MOSFET display ON/OFF control button.

## Impact

- **Backend (`_backend`):** New in-memory ToF telemetry/command service, new routes in `_backend/src/routers/dev.ts`, new `TOF_AGENT_TOKEN` environment variable (`.env`), unit tests in `_backend/tests/dev-status.test.ts`.
- **Frontend (`_frontend/smarthub`):** New ToF API/SSE helpers in `app/composables/use-smarthub-api.ts`, new `TOF & DISPLAY` card and SSE client lifecycle in `app/components/dev-status-overlay.vue`.
- **Raspberry Pi (`smarthub` / `hardware/pi-tof-agent/`):** New Python agent script, systemd unit template (`smarthub-tof-agent.service`), and `/etc/default/smarthub-tof-agent` configuration deployed to the Pi.
- **Docs (`docs/presence-and-backlight-setup.md`):** Update Grove MOSFET `VCC` note (unplugged when using external 12V) and document `smarthub-tof-agent.service`.
