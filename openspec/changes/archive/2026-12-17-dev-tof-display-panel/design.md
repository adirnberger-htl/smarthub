# Design

## Context

See `proposal.md` for motivation. SmartHub's runtime topology separates the hardware host from the application server:

- **Raspberry Pi 2B (`smarthub`, `10.42.0.248`)**: Owns the `VL53L1X` ToF sensor (`/dev/i2c-1`, `0x29`) and Seeed Grove `CJQ4435` 12V MOSFET (`GPIO 17`, controlled via `/usr/bin/pinctrl`). Runs headless Chromium kiosk pointing at `http://10.42.0.25/dashboard?kiosk=1`. Already has `~/tof-venv` with `adafruit-circuitpython-vl53l1x` installed and 1080p EDID locked in `/boot/firmware/cmdline.txt`.
- **SmartHub Backend (`smarthub-ct`, Proxmox LXC `10.42.0.25`, or laptop `:3000` in dev)**: Runs Express (`_backend/src/routers/dev.ts`) behind nginx (`/api/` reverse proxy). Already uses SSE (`GET /api/dev/logs/stream`, `GET /api/devices/events`) with `X-Accel-Buffering: no`.
- **Frontend (`_frontend/smarthub/app/components/dev-status-overlay.vue`)**: Renders three corner HUD cards (`KNX ROUTER` top-left, `API STATUS` top-right, `LIVE TERMINAL` bottom-right). Bottom-left (`left: 0; bottom: 0; 120x120px`) is occupied by `settings-button.vue`.

## Goals / Non-Goals

**Goals:**
- Stream live `VL53L1X` distance readings (~5–10 Hz when dev HUD is open) to any authenticated dev overlay (Pi kiosk or laptop browser).
- Provide a reliable manual MOSFET `ON / OFF` toggle button in the dev overlay with ~150 ms round-trip feedback and no inbound ports or hardcoded Pi IPs on the backend.
- Keep CPU, memory, and network impact negligible on the Raspberry Pi 2B (`920 MiB` RAM) and avoid UI jank.
- Default the display ON whenever the Pi agent boots so the kiosk works normally before automated presence wake/sleep is implemented.

**Non-Goals:**
- Automated presence zones, predictive 2.4s pre-wake state machine, SPAD ROI configuration UI, or SmartHub routine wake hooks.
- Persisting ToF readings to SQLite or historical graphing.
- Multi-Pi / multi-sensor discovery.

## Decisions

### 1. Outbound Pi Push + Piggybacked Monotonic Commands (No Inbound Pi Server)
- **Decision:** The Pi agent makes outbound `POST /api/dev/tof` calls to the backend. Every response returns `{ ok: true, watchers: number, command: { id: number, displayOn: boolean | null } }`.
- **Why:** Eliminates any need for the backend to know the Pi's IP (survives DHCP changes and the planned `10.42.0.x` → `192.168.1.x` home-router migration), requires no HTTP server or firewall openings on the Pi, and reuses standard library `urllib.request` in Python with zero extra pip dependencies.
- **Alternative considered:** Exposing an HTTP/SSE server on the Pi (`:8765`) queried directly by Chromium or proxied by the backend. Rejected because browser-direct breaks on laptop dev browsers/CORS and backend-proxied hardcodes Pi IP.

### 2. Monotonic `commandId` for Manual Display Toggle
- **Decision:** `POST /api/dev/tof/display { on: boolean }` increments an in-memory `commandId` counter and sets `command.displayOn`. Backend initializes `{ id: 0, displayOn: null }` at boot. The Pi tracks `lastAppliedCommandId`:
  - If `command.id === 0` (backend restarted), Pi resets `lastAppliedCommandId = 0` without toggling `GPIO 17`.
  - If `command.id > lastAppliedCommandId` and `command.displayOn !== null`, Pi runs `pinctrl set 17 op dh|dl` once and sets `lastAppliedCommandId = command.id`.
  - Pi always reads real hardware state via `pinctrl get 17` and reports it back in `displayOn`.
- **Why:** Prevents backend container restarts from blanking the display, executes each UI click exactly once, and allows ad-hoc SSH `pinctrl` commands without the daemon fighting the operator.

### 3. Dedicated In-Memory Backend Service (`_backend/src/services/tof-service.ts`) + SSE Stream (`GET /api/dev/tof/stream`)
- **Decision:** Keep ToF state in a small `EventEmitter` singleton (`TofTelemetryService`) parallel to `DevLogBuffer`. Expose:
  - `POST /api/dev/tof` authenticated with constant-time comparison against `process.env.TOF_AGENT_TOKEN` via `X-Tof-Token` header (`503` if token env var is unset, `401` if missing/wrong).
  - `GET /api/dev/tof/stream` (`requireAuth`) emitting `tof-state` SSE events and maintaining an active `watchers` gauge.
  - `POST /api/dev/tof/display` (`requireAuth`) to queue manual ON/OFF commands.
  - Include `tof` snapshot inside `GET /api/dev/status` for single-call diagnostics and initial fallback.
- **Why:** Keeps high-frequency ~6–7 Hz ToF telemetry completely isolated from `/api/devices/events` (KNX) and `/api/dev/logs/stream` (logs) so normal dashboard pages without dev mode receive zero ToF traffic, and allows exact watcher counting (`watchers > 0`) to throttle the Pi agent automatically.

### 4. Adaptive Pi Cadence + Zero-Blur Left-Column HUD Card
- **Decision:**
  - Pi polls/posts every `150 ms` (~6.7 Hz) while `watchers > 0`, dropping to `1000 ms` (1 Hz) heartbeat when `watchers === 0`.
  - Frontend renders a collapsible `TOF & DISPLAY` card inside a vertical left-side flex stack (together with `KNX ROUTER`, `top: 14px; left: 14px`) so it automatically sits below `KNX ROUTER` whether `KNX ROUTER` is expanded or collapsed, never overlapping the bottom-left `settings-button.vue` hover zone (`120x120px`) or bottom-right `LIVE TERMINAL`.
  - Card uses solid high-contrast dark background (`rgba(8, 10, 16, 0.96)`), no `backdrop-filter`, and instant bar width updates (no CSS transition) to keep Raspberry Pi 2B Chromium rendering smooth.
  - Stale detection runs on the frontend's existing 1-second clock (`now.value - updatedAt > 2000ms` → `OFFLINE` badge).

### 5. Repo-Tracked Pi Agent & Deployment Layout
- **Decision:** Store the Pi agent under `hardware/pi-tof-agent/`:
  - `smarthub-tof-agent.py` (Python 3 script using `~/tof-venv`, `adafruit_vl53l1x`, stdlib `urllib.request`, and `subprocess` calls to `/usr/bin/pinctrl`)
  - `smarthub-tof-agent.service` (systemd unit running as user `smarthub` — already in `i2c` and `gpio` groups — with `Restart=always`, `RestartSec=3`, reading `/etc/default/smarthub-tof-agent`)
  - `smarthub-tof-agent.env.example` (`BACKEND_URL`, `TOF_AGENT_TOKEN`, `GPIO_PIN=17`, `ACTIVE_INTERVAL_MS=150`, `IDLE_INTERVAL_MS=1000`, `DEFAULT_DISPLAY_ON=1`)
- **Why:** Keeps hardware code versioned in git instead of orphaned on the Pi SD card, and cleanly separates secrets (`TOF_AGENT_TOKEN`) into `/etc/default/smarthub-tof-agent` (`chmod 600`) and Proxmox `/opt/smarthub/.env`.

## Risks / Trade-offs

- **Pi `smarthub` user GPIO permissions** → Verify `id smarthub` includes `gpio` and `i2c` groups during install (`pinctrl set 17 op dh` already succeeded as `smarthub` without `sudo`).
- **Two processes accessing `/dev/i2c-1`** → Once `smarthub-tof-agent.service` runs, running `~/test-tof.py` manually would contend for `VL53L1X`; document stopping the service before running ad-hoc I2C test scripts.
- **High-frequency `pinctrl get 17` subprocess overhead at 6.7 Hz on Pi 2B** → `pinctrl` is a tiny C binary (~1–2 ms), and we only need to run `pinctrl get 17` every ~1s or immediately after applying a command (keeping cached state in between, refreshed once per second to detect manual SSH toggles) — keeps Pi CPU under 1%.
- **Stale token mismatch between Proxmox `.env` and Pi `/etc/default/smarthub-tof-agent`** → Generate one random hex token during deployment, write to both `/opt/smarthub/.env` (and local `_backend/.env` for dev) and `/etc/default/smarthub-tof-agent`, and verify `200 OK` in `journalctl -u smarthub-tof-agent`.

## Migration Plan

1. Implement backend service, routes, and unit tests (`_backend`), plus frontend API helpers and `TOF & DISPLAY` card (`_frontend`).
2. Add `hardware/pi-tof-agent/` scripts/unit files and update `docs/presence-and-backlight-setup.md`.
3. Configure `TOF_AGENT_TOKEN` in `_backend/.env` (dev) and `/opt/smarthub/.env` (CT 100), deploy backend/frontend to CT 100, and install/enable `smarthub-tof-agent.service` on `smarthub` Pi.
4. Rollback: `sudo systemctl disable --now smarthub-tof-agent` on Pi and revert branch commit; no database schema changes exist.
