# Proposal

## Why

When SmartHub's `LH-F25B-CV1` bedroom display powers on via the 12V MOSFET in a dark room, jumping straight to full brightness creates an unpleasant morning jumpscare, while daytime sunlight through the South and West windows requires high brightness for legibility. We empirically verified that `LH-F25B-CV1` supports smooth, OSD-free hardware backlight dimming over HDMI DDC/CI (`VCP 0x10` on `/dev/i2c-2`, address `0x37`), remembers `Brightness = 0` across 12V power-off, and responds `0.74s` after 12V power-on — and SmartHub's backend already holds live KNX outdoor lux, blind positions, and room lights in RAM. Combining DDC/CI wake fade-in with KNX-driven ambient auto-brightness gives zero-hardware smooth wake-ups and automatic room-matched brightness.

## What Changes

- **KNX Ambient Brightness Model (`ambient-display-brightness`):**
  - Add a pure, zero-I/O backend ambient brightness calculator (`_backend/src/services/ambient-brightness.ts`) using live KNX in-memory state and the calibrated `KZ West` room model (`private/room-lighting-map.md`):
    - **Big South Window (`blind-south`, `luxSouth`, weight `1.00`)** + **Small West Window (`blind-west`, `luxWest`, weight `0.45`)** with blind openness `(1 - height/100) + (height/100) * (1 - slat/100) * 0.45` and logarithmic `log10(1 + effectiveLux) / log10(1 + 50000)` daylight curve (falling back safely to `sunElevation` when KNX is offline/fallback).
    - **Room lights:** `ceiling-light` (`0.78`), `desk-light` (`0.55 * brightness/100`), `room-leds` (`0.10 * brightness/100`), combined with daylight into `ambientScore` (`0..1`) and mapped to `[minBrightness .. maxBrightness]` (or `manualBrightness` when auto-brightness is disabled).
  - Include `{ targetBrightness, ambient: { mode, score, daylightScore, artificialScore, effectiveLux, knxSource } }` in every `POST /api/dev/tof` response and stream it in `GET /api/dev/tof/stream`.
- **Settings UI & Validation (`presence-auto-wake-settings`):**
  - Extend `PresenceConfig` in `user_settings.settings_json` (no DB migration) with clamped defaults: `wakeFadeEnabled: true`, `wakeFadeDurationMs: 1000` (`0..2500`), `autoBrightnessEnabled: true`, `minBrightness: 8` (`0..80`), `maxBrightness: 92` (`minBrightness..100`), `manualBrightness: 45` (`0..100`).
  - Add compact Wake Fade & Ambient Brightness controls inside the existing `Presence & Auto-Wake (ToF)` card in `_frontend/smarthub/app/pages/settings.vue`.
- **Pi DDC/CI Brightness Fade & Glide (`pi-tof-display-agent`):**
  - Add a non-blocking, resilient DDC/CI `VCP 0x10` controller (`/dev/i2c-2`, `0x37`, using existing `smbus2`) to `hardware/pi-tof-agent/smarthub-tof-agent.py`:
    - Dim to `0` immediately before cutting 12V (`GPIO 17 = dl`) so the panel always boots dark.
    - On 12V power-on (`ACTIVE` / `ROUTINE` / `MANUAL ON`), hold `0` until `~2.35s` after 12V ON (when `LH-F25B-CV1` backlight ignites) and smoothly ramp `0 -> targetBrightness` over `wakeFadeDurationMs` (~50 ms steps). Never fade during an aborted `PRE_WAKE`.
    - While awake and settled, smoothly glide `VCP 0x10` toward `targetBrightness` whenever `|target - current| >= 3` (hysteresis avoids hunting), reporting `currentBrightness` back in telemetry.
    - Fail gracefully if `/dev/i2c-2` is momentarily busy or unavailable without disrupting `VL53L1X` or `GPIO 17`.
- **Dev HUD Ambient Brightness Breakdown (`dev-status-overlay`):**
  - Extend the `TOF & DISPLAY` card in `_frontend/smarthub/app/components/dev-status-overlay.vue` to show live `BRIGHTNESS: 42% (AUTO)` (with current/target when fading) plus a compact `SUN / LIT` ambient breakdown row so room weights can be verified live while toggling KNX lights or blinds.

## Capabilities

### New Capabilities
- `ambient-display-brightness`: Zero-I/O KNX ambient brightness engine (South/West window lux × blind openness + room lights) and hardware HDMI DDC/CI `VCP 0x10` wake fade-in and runtime brightness gliding.

### Modified Capabilities
- `presence-auto-wake-settings`: Add validated wake-fade and auto/manual brightness settings to `user_settings.settings_json` and the `Presence & Auto-Wake (ToF)` Settings UI card.
- `pi-tof-display-agent`: Add resilient HDMI DDC/CI (`VCP 0x10` on `/dev/i2c-2`) pre-sleep dim, `2.35s`-timed smooth wake fade, and hysteretic live brightness gliding.
- `dev-status-overlay`: Deliver `targetBrightness` and ambient breakdown in `POST /api/dev/tof` / SSE `tof-state`, accept `currentBrightness` from Pi, and display live brightness + `SUN / LIT` breakdown in the `TOF & DISPLAY` dev HUD card.

## Impact

- **Backend (`_backend`):** New `_backend/src/services/ambient-brightness.ts`, updates to `_backend/src/services/presence-config.ts`, `_backend/src/services/tof-service.ts`, `_backend/src/routers/dev.ts`, and unit tests in `_backend/tests/dev-status.test.ts`.
- **Frontend (`_frontend/smarthub`):** Updates to `app/composables/use-settings.ts`, `app/composables/use-smarthub-api.ts`, additive controls in `app/pages/settings.vue`, and brightness/ambient telemetry rows in `app/components/dev-status-overlay.vue`.
- **Raspberry Pi (`hardware/pi-tof-agent/`):** Upgrade `smarthub-tof-agent.py` (DDC/CI controller + non-blocking fade/glide scheduler), expand `test_agent.py`, update `docs/presence-and-backlight-setup.md`.
- **Live Systems:** Deploy updated backend/frontend to Proxmox `CT 100` (`smarthub-ct`) and updated agent to `smarthub` Pi, then verify live wake fade-in, KNX light/blind reaction, and dev HUD brightness readout.
