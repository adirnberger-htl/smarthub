# Design

## Context

See `proposal.md` for motivation and empirical hardware test results. Key existing codebase facts:
- `user_settings` in SQLite (`_backend/src/repo/settings-repo.ts`) stores arbitrary settings in a `settings_json` column via `upsertSettings` merge semantics — adding a `presence` key requires **zero schema migration**.
- `routines` + `routine_days` (`_backend/src/repo/routines-repo.ts`) store `start_time` (`HH:MM`), `end_time` (`HH:MM`), and `day_of_week` (`0=Sun..6=Sat`), evaluated in local time (`Europe/Berlin`) exactly as in `_frontend/smarthub/app/pages/dashboard.vue`.
- `hardware/pi-tof-agent/smarthub-tof-agent.py` already owns `VL53L1X` (`adafruit_vl53l1x`, which natively exposes `roi_xy` and `roi_center`) and `GPIO 17` (`pinctrl`), with a `2.5s` `data_ready` stall watchdog and monotonic `command.id` execution.
- `_frontend/smarthub/app/pages/settings.vue` currently has uncommitted redesign changes in the user's working tree — all edits to `settings.vue` must be strictly additive inside its existing `Dashboard & Display` section so no in-progress user edits are lost.

## Goals / Non-Goals

**Goals:**
- Run a deterministic, low-latency (~100 ms / 10 Hz) presence & predictive pre-wake state machine locally on the Raspberry Pi so display wake/sleep stays instant and resilient even if the backend restarts.
- Allow tuning all distance zones, timing parameters, routine wake, and SPAD ROI cone size/aim directly from SmartHub Settings UI with ~1s propagation to the Pi (and disk caching on Pi for offline boots).
- Enforce empirical hardware safety guards (`>= 3s` minimum OFF cooldown for `LH-F25B-CV1` capacitor discharge, 2-sample debounce against night IR spikes, `2.0s` flash-free pre-wake abort).
- Give clean visibility and manual override (`MANUAL` hold + `AUTO` resume) in the existing `TOF & DISPLAY` dev HUD card.

**Non-Goals:**
- Multi-kiosk / multi-room presence profile management.
- Per-routine wake opt-out flags (a single global `routineWakeEnabled` toggle is sufficient; any active routine wakes the display when enabled).
- Historical occupancy charts or database logging of distance readings.

## Decisions

### 1. Presence Config Schema & Clamping (`_backend/src/services/presence-config.ts`)
- **Decision:** Define a single canonical `PresenceConfig` type and sanitizer shared across `settings.ts` and `dev.ts`:
  ```ts
  export interface PresenceConfig {
    version: number; // monotonic epoch-ms or revision bumped on save
    enabled: boolean; // default true
    activeDistanceCm: number; // 30..350, default 200
    preWakeDistanceCm: number; // activeDistanceCm..400, default 350
    preWakeAbortMs: number; // 1000..2500, default 2000
    graceSeconds: number; // 5..300, default 45
    cooldownSeconds: number; // 3..30, default 5
    routineWakeEnabled: boolean; // default true
    roiWidth: number; // 4..16, default 16
    roiHeight: number; // 4..16, default 16
    roiOffsetX: number; // -6..6, default 0
    roiOffsetY: number; // -6..6, default 0
  }
  ```
- **Kiosk user resolution:** Look up the user specified by `process.env.KIOSK_USER_ID` if set, otherwise the most recently updated row in `user_settings` (falling back to defaults if empty). Evaluate `routineActive` across that user's routines (or all routines if no `KIOSK_USER_ID` and only one user exists) using `Intl.DateTimeFormat('en-GB', { timeZone: process.env.SMARTHUB_TIMEZONE || 'Europe/Berlin', ... })` so Docker UTC containers still evaluate Vienna/Berlin local time accurately!
- **Why:** Prevents the classic Docker UTC-vs-local-time bug where a 07:00 routine triggers at 08:00/09:00, and avoids any SQLite migration.

### 2. Local 10 Hz State Machine Decoupled from Adaptive Backend HTTP Push
- **Decision:** Split the Pi agent's main loop into:
  - **Local tick (~100 ms / 10 Hz):** Read `VL53L1X`, feed `(distance_cm, routine_active, config, now)` into a pure, unit-testable `PresenceStateMachine` class, apply any resulting `GPIO 17` transition immediately.
  - **Outbound HTTP push (`POST /api/dev/tof`):** Send whenever `(now - last_post_at) >= push_interval` (`150 ms` when `watchers > 0`, `1000 ms` when `watchers === 0`) **OR** immediately when `(state, displayOn)` changes!
- **State transition table:**
  - Startup: `GPIO 17 = HIGH`, state = `GRACE` (countdown = `graceSeconds`) if `config.enabled` else `ACTIVE`.
  - `MANUAL`: Entered only on new backend command `{ mode: "manual", displayOn: bool }`. Drives `GPIO 17` to `displayOn` (respecting `cooldownSeconds` if turning ON right after OFF? No — manual toggle executes immediately on user click, except records `last_off_at` when turning OFF). Exited only on `{ mode: "auto" }`.
  - `COOLDOWN`: Entered whenever auto logic turns `GPIO 17` OFF (from `PRE_WAKE` abort or `GRACE` expiry). Forces `GPIO 17` OFF for `cooldownSeconds` (floor 3s) before transitioning to `SLEEPING`.
  - `SLEEPING`: `GPIO 17` OFF.
    - If `not config.enabled` → `ACTIVE` (`GPIO 17` ON).
    - If `config.routineWakeEnabled and routine_active` → `ROUTINE` (`GPIO 17` ON).
    - Else if `distance <= activeDistanceCm` for 2 consecutive samples → `ACTIVE` (`GPIO 17` ON).
    - Else if `activeDistanceCm < distance <= preWakeDistanceCm` (when `preWakeDistanceCm > activeDistanceCm`) for 2 consecutive samples → `PRE_WAKE` (`GPIO 17` ON).
  - `PRE_WAKE`: `GPIO 17` ON, timer started at entry.
    - If `config.routineWakeEnabled and routine_active` → `ROUTINE`.
    - Else if `distance <= activeDistanceCm` → `ACTIVE`.
    - Else if `(now - pre_wake_started_at) * 1000 >= preWakeAbortMs` → `GPIO 17` OFF → `COOLDOWN`.
  - `ROUTINE`: `GPIO 17` ON. While `config.routineWakeEnabled and routine_active`, stay in `ROUTINE`. When routine ends → `GRACE` (starts full grace countdown so display doesn't abruptly snap off).
  - `ACTIVE`: `GPIO 17` ON.
    - If `config.routineWakeEnabled and routine_active` → `ROUTINE`.
    - Else if `config.enabled` and (`distance is None` or `distance > activeDistanceCm`) → `GRACE` (countdown = `graceSeconds`).
  - `GRACE`: `GPIO 17` ON, counting down `graceSeconds`.
    - If `not config.enabled` → `ACTIVE`.
    - If `config.routineWakeEnabled and routine_active` → `ROUTINE`.
    - Else if `distance is not None and distance <= activeDistanceCm` → `ACTIVE` (cancels countdown).
    - Else if `graceRemainingS <= 0` → `GPIO 17` OFF → `COOLDOWN`.

### 3. Human-Friendly SPAD ROI Center Translation
- **Decision:** Translate `(roiOffsetX, roiOffsetY)` (`-6..+6`) to ST's 16×16 SPAD grid `(col, row)` centered at `(8, 8)` (ST factory default `roi_center = 199`), clamping `(col, row)` so the requested `(roiWidth, roiHeight)` box stays within `0..15`, then map `(col, row)` to the ST UM2555 VL53L1X SPAD index:
  - Top half (`row` 8..15): `spad = 128 + (col << 3) + (15 - row)` (corners `(0,15)=128`, `(15,15)=248`, center `(8,8)=199`).
  - Bottom half (`row` 0..7): `spad = ((15 - col) << 3) + row` (corners `(0,0)=120`, `(15,0)=0`, `(8,7)=63`).
- **Live ROI update:** When `(roiWidth, roiHeight, roiOffsetX, roiOffsetY)` changes, stop ranging → set `roi_xy` and `roi_center` → start ranging + `clear_interrupt()`. Unit tests verify all four corners (`128, 248, 120, 0`) and center (`199`).

### 4. Local Disk Config Cache on Pi
- **Decision:** Store synced config JSON atomically (`tmp` + `os.replace`) at `/home/smarthub/.cache/smarthub-tof-agent-config.json` (writable by service user `smarthub` with no extra root directory setup needed). On startup, load cached config if present (falling back to safe defaults).

### 5. Dev HUD & Settings UI Structure
- **Dev HUD (`dev-status-overlay.vue`):**
  - Header pill shows live state (`ACTIVE`, `PRE_WAKE`, `GRACE 32s`, `ROUTINE`, `COOLDOWN 4s`, `MANUAL`, `SLEEPING`, or `OFFLINE`).
  - `0–400 cm` bar shows two subtle vertical tick lines positioned at `(activeDistanceCm / 400) * 100%` (green) and `(preWakeDistanceCm / 400) * 100%` (amber).
  - Action row has `DISPLAY: ON / OFF` button (full width in `AUTO` mode; shares row with compact `AUTO` button when `mode === 'manual'`).
- **Settings UI (`settings.vue`):**
  - Add a clean `Presence & Auto-Wake (ToF)` sub-card inside the existing `Dashboard & Display` card, matching existing `.settings-card` / toggle / slider styling, with clear labels, live units (`cm`, `ms`, `s`), a small visual 16×16 ROI cone preview box showing width/height/aim, and instant persistence via `saveSettings()` (existing `PUT /api/settings`).

## Risks / Trade-offs

- **Docker container timezone mismatch for Routine Wake** → Explicitly format current weekday and `HH:MM` using `Intl.DateTimeFormat` with `SMARTHUB_TIMEZONE` defaulting to `Europe/Berlin`, covered by unit tests with explicit timestamps.
- **Uncommitted changes in `settings.vue`** → Inspect exact target lines in `settings.vue` before editing and make strictly additive edits; never overwrite or reformat unrelated sections.
- **Narrow ROI reduces max measurable range slightly** → Default ROI stays `16×16` (full 400 cm range) so out-of-the-box behavior matches current verified hardware, while Settings sliders let the user narrow to `8×16` and aim right once mounted in the wood frame.
- **Pre-wake flicker if `preWakeAbortMs` is tuned too high** → Clamp `preWakeAbortMs` max to `2500 ms` with default `2000 ms` (empirically verified zero-flash on `LH-F25B-CV1`) and show a helper note in Settings (`~2000 ms recommended for zero flash`).

## Migration Plan

1. Implement backend `presence-config.ts`, `tof-service.ts`, `dev.ts`, `settings.ts`, and unit tests.
2. Implement frontend types (`use-settings.ts`, `use-smarthub-api.ts`), Settings card (`settings.vue`), and upgraded `TOF & DISPLAY` HUD (`dev-status-overlay.vue`).
3. Upgrade Pi `smarthub-tof-agent.py` + `test_agent.py` + docs (`docs/presence-and-backlight-setup.md`).
4. Deploy backend/frontend to Proxmox `CT 100` (`smarthub-ct`) and updated agent to `smarthub` Pi, then verify Settings persistence, live ROI change, pre-wake abort, grace-to-sleep, routine wake, and `MANUAL`/`AUTO` switching.
5. Rollback: set `Auto-Wake Enabled = false` in Settings (or revert branch/agent file); no DB migration to undo.
