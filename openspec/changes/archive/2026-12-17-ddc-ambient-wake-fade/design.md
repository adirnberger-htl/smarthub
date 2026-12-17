# Design

## Context

See `proposal.md` for motivation and empirical hardware test findings on `LH-F25B-CV1`. Key existing system facts:
- SmartHub backend already maintains live KNX environment (`luxSouth`, `luxWest`, `sunElevation`, `source`) in `_backend/src/repo/knx-repo.ts` and room devices (`ceiling-light`, `desk-light`, `room-leds`, `blind-south`, `blind-west`) in `_backend/src/repo/device-repo.ts` (`globalDeviceService.listDevices()` + `globalDeviceService.getEnvironment()`).
- Room-specific geometry and light weights for `KZ West` are documented locally in gitignored `private/room-lighting-map.md` (Big South Window `1.00`, Small West Window `0.45`, Ceiling LED Panel `0.78`, Desk Hanging Panel `0.55 × brightness`, Under-Desk LEDs `0.10 × brightness`).
- On the Pi (`smarthub`), `/dev/i2c-2` exposes the HDMI DDC/CI bus (`0x37`). `smbus2` is already installed in `~/tof-venv`, and user `smarthub` already has `i2c` group access.
- Empirically verified on `LH-F25B-CV1`: `VCP 0x10` (`0..100`) dims physical LED backlight smoothly with zero OSD bar, persists `0` across 12V MOSFET power-off, and responds `0.74s` after 12V ON (1.6s before backlight ignition at `~2.35s`).

## Goals / Non-Goals

**Goals:**
- Deliver zero-jumpscare hardware backlight fade-in (`0 -> targetBrightness`) timed to `LH-F25B-CV1`'s `2.35s` wake without breaking flash-free `2.0s` `PRE_WAKE` aborts.
- Automatically match display brightness to room illumination using existing KNX lux, blind positions, and room lights in RAM (< 0.1 ms per evaluation, zero extra hardware or API traffic).
- Expose wake-fade and auto/manual brightness sliders in Settings (`user_settings.settings_json`, zero DB migration) and show live brightness + `SUN / LIT` breakdown in the Dev HUD `TOF & DISPLAY` card.

**Non-Goals:**
- Adding a physical ambient light sensor (BH1750/VEML7700) or modifying `LH-F25B-CV1` hardware (`BL_EN`).
- Removing the `[HDMI]` scaler firmware popup (mitigated via OSD Transparency = 100 + starting wake at `Brightness = 0`).
- Per-device weight sliders in Settings UI (calibrated room constants in backend keep Settings clean and focused).

## Decisions

### 1. Pure Ambient Brightness Engine (`_backend/src/services/ambient-brightness.ts`)
- **Decision:** Implement `computeAmbientBrightness(env, devices, config)` as a pure function reading live `globalDeviceService.getEnvironment()` and `globalDeviceService.listDevices()`:
  - **Blind openness:** `openness(h, s) = (1 - h/100) + (h/100) * (1 - s/100) * 0.45` (using `0.5` if `heightPos` is undefined, and `0` for `slatAngle` if undefined when raised).
  - **Daylight score:**
    - When `env.source === 'knx'`: `effectiveLux = max(0, env.luxSouth) * openSouth * 1.00 + max(0, env.luxWest) * openWest * 0.45`; `daylightScore = clamp(log10(1 + effectiveLux) / log10(1 + 50000), 0, 1)`.
    - When `env.source !== 'knx'` (fallback/mock): estimate from `env.sunElevation` (`<= 0` → `0`, `0..45°` → linear `0..0.65`) multiplied by `(openSouth * 1.00 + openWest * 0.45) / 1.45`.
  - **Artificial score:** `ceiling = on ? 0.78 : 0`, `desk = on ? 0.55 * (b/100) : 0`, `leds = on ? 0.10 * (b/100) : 0`; `artificialScore = clamp(max + 0.15 * secondMax, 0, 1)`.
  - **Combine & map:** `score = clamp(max(daylight, artificial) + 0.18 * min(daylight, artificial), 0, 1)`; `targetBrightness = config.autoBrightnessEnabled ? round(minB + score * (maxB - minB)) : config.manualBrightness`.
- **Why:** Runs in-memory with zero I/O, trivially unit-testable across all bedroom lighting scenarios, and immediately reflects KNX telegrams without waiting for any polling timer.

### 2. Non-Blocking DDC/CI Controller & Fade/Glide Scheduler on Pi (`smarthub-tof-agent.py`)
- **Decision:** Keep the main Pi loop fast (~10 Hz when idle, ~20 Hz / 50 ms step tick only while a fade or glide is actively animating!) using a stateful `BrightnessFader` helper + `DdcBrightnessController` (`/dev/i2c-2`, `0x37`, `VCP 0x10`):
  - **Pre-sleep dim:** Right before `gpio.set_display(False)` (when `wakeFadeEnabled`), send `ddc.set_brightness(0)` once (~2 ms) so `LH-F25B-CV1` saves `0` before losing 12V.
  - **Wake sequence (when `gpio` transitions `False -> True`):**
    - Record `wake_at = now`.
    - If `wakeFadeEnabled` and `wakeFadeDurationMs > 0`:
      - At `wake_at + 1.0s` (once): send `ddc.set_brightness(0)` (defensive clamp while screen is still dark, in case board was power-cycled manually).
      - At `wake_at + 2.35s`: start ramping `0 -> targetBrightness` linearly over `wakeFadeDurationMs` in ~50 ms steps (~20 steps for 1000 ms).
      - If `display_on` goes `False` before `wake_at + 2.35s` (e.g., `PRE_WAKE` aborted at `2.0s`), immediately cancel the pending fade — `VCP 0x10` never rises above `0`!
    - If `not wakeFadeEnabled` or `wakeFadeDurationMs === 0`: once `wake_at + 1.2s` passes, set `targetBrightness` directly in one write.
  - **Live runtime glide (while awake & settled):**
    - When `abs(targetBrightness - currentBrightness) >= 3` (or `targetBrightness in (0, 100)` and `targetBrightness != currentBrightness`), smoothly step `2` brightness units every ~50 ms until reaching `targetBrightness`.
    - During startup (when agent starts with display already ON), read initial brightness via `ddc.get_brightness()` once and smoothly glide to `targetBrightness` once backend responds.
  - **Failure isolation:** Catch all `OSError` / missing `/dev/i2c-2` exceptions inside `DdcBrightnessController` with rate-limited warning logs so ToF presence and MOSFET control never break if HDMI cable is unplugged.

### 3. Extended Telemetry & Live KNX Broadcast into ToF SSE
- **Decision:**
  - `POST /api/dev/tof` accepts optional `currentBrightness` (`0..100` or `null`) and returns `{ ok, watchers, command, routineActive, config, targetBrightness, ambient }`.
  - When KNX devices or environment change (`globalDeviceService` emits `device-state` / `environment-state`), recompute ambient brightness and broadcast updated `tof-state` to any open `/api/dev/tof/stream` dev HUD watchers immediately so the user sees `SUN / LIT` and `targetBrightness` react in real time when flipping a light switch or moving blinds!
  - `TOF & DISPLAY` card adds two ultra-compact monospace rows (`BRIGHTNESS: 42% (AUTO)` or `42% -> 74% (AUTO)`, and `AMBIENT: SUN 0.35 · LIT 0.78`) with zero `backdrop-filter` or CSS transitions.

## Risks / Trade-offs

- **DDC/CI write latency (~2–5 ms per I2C write) during active fade** → Step interval of 50 ms (~20 writes over 1s) uses < 10% of one core for 1 second, keeping 10 Hz ToF sampling responsive.
- **Settings UI growing tall inside `Dashboard & Display`** → Group Wake Fade + Ambient Brightness cleanly as a compact subsection inside the existing `Presence & Auto-Wake (ToF)` card; hide `minBrightness`/`maxBrightness` when Auto is off (showing `manualBrightness` instead), and hide `manualBrightness` when Auto is on.
- **EEPROM wear on `LH-F25B-CV1`** → Some scalers write `VCP 0x10` to EEPROM after ~2s idle rather than on every 50 ms step; `>= 3` hysteresis + gliding only on real lighting changes keeps writes infrequent (a handful per day).

## Migration Plan

1. Implement `_backend/src/services/ambient-brightness.ts`, extend `presence-config.ts`, `tof-service.ts`, `dev.ts`, and `dev-status.test.ts`.
2. Update frontend `use-settings.ts`, `use-smarthub-api.ts`, `settings.vue` (additive inside `Presence & Auto-Wake`), and `dev-status-overlay.vue`.
3. Upgrade `hardware/pi-tof-agent/smarthub-tof-agent.py` + `test_agent.py` + `docs/presence-and-backlight-setup.md`.
4. Deploy to Proxmox `CT 100` (`smarthub-ct`) and `smarthub` Pi, then verify live wake fade-in, KNX light/blind ambient updates in Dev HUD, and Settings persistence.
5. Rollback: disable `wakeFadeEnabled` / `autoBrightnessEnabled` in Settings (or revert branch); no DB migration to undo.
