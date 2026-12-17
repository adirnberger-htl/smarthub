# Proposal

## Why

Live hardware testing on the Raspberry Pi 2B kiosk (`smarthub`) and `KZ West` KNX installation uncovered four user-visible defects across dimming, display brightness, and window blind controls: the desk dimmer saturates at 40% and flashes 100% when dimming up from 0%, HDMI DDC/CI `VCP 0x10` wraps back to near-dark above raw value `38`, the Three.js WebGL2 blind viewport renders a black box on the Pi 2B's VideoCore IV OpenGL ES 2.0 GPU, and open-loop rotary blind angle control fights the actuator's discrete `~9.5°` relative-step hardware instead of matching the physical KNX short/long-press wall switch behavior.

## What Changes

- **Fix KNX desk light dimming protocol (`0/0/96` / `0/0/95`)**: Encode and decode `desk-light` brightness on `0/0/96` as raw `0..100` (`DPT 5.004`) instead of scaled `0..255` (`DPT 5.001`), and omit the trailing `switchGA = ON` (`0/0/95`) telegram when setting `brightness > 0` so the dimmer does not recall its 100% switch-on brightness when turning on at low levels.
- **Scale HDMI DDC/CI brightness to true panel range (`0..38`)**: Map logical `0..100%` brightness linearly onto raw `VCP 0x10` values `0..38` (configurable via `TOF_DDC_MAX_RAW`, default `38`) in `DdcBrightnessController`, reverse-scale readbacks, and deduplicate consecutive identical raw I2C writes so fades and manual brightness never wrap dark and reach full native display brightness.
- **Replace WebGL2 Three.js blind visualization with a lightweight flat SVG side cross-section**: Rewrite `blind-3d-viewport.vue` to render a crisp, zero-gradient flat SVG side cross-section (`OUTSIDE | 6 rotating louvers | ROOM`) showing live KNX sun/moon rays and live interior room lighting (`ceiling-light`, `desk-light`, `room-leds`) with zero WebGL dependency and pre-mounted `v-show` OSD display for instant Pi 2B kiosk responsiveness.
- **Match physical KNX wall-switch blind controls on Buttons 2 & 3 and simplify the rotary knob to 3 light slots**:
  - Detect `keydown`/`keyup` hold duration on Button 2 (`btn2_blinds_up`) and Button 3 (`btn3_blinds_down`): short press (`< 400 ms`) sends 1 `stepUp`/`stepDown` pulse (`0/1/36`, also stopping moving blinds mid-travel) and displays the live standalone side-view blind OSD updating from `0/1/71`; long press (`>= 400 ms`) sends full `up`/`down` (`0/1/28`) immediately while held.
  - Remove `blind_angle` from the rotary knob cycle order (migrating persisted 4-slot `localStorage` arrays cleanly to the 3 light slots: `desk_brightness`, `led_rgb`, `led_brightness`), and guard light sliders against in-flight SSE overwrites.
  - Calibrate legacy backend `slatAngle` step sizing to the empirically measured `~10.5%/step` without blocking locks.

## Capabilities

### New Capabilities

(None — all changes refine existing SmartHub capabilities.)

### Modified Capabilities

- `knx-control`: Update desk light dimming to `DPT 5.004` without trailing `switchGA = ON` on `brightness > 0`, and calibrate legacy `slatAngle` step count to `~10.5%/step` (`1..10` pulses, zero-delta no-op).
- `pi-tof-display-agent`: Map logical `0..100%` brightness linearly to hardware `0..max_raw` (`VCP 0x10`, default `max_raw = 38`, configurable via `TOF_DDC_MAX_RAW`), reverse-scale DDC/CI readbacks, and skip redundant identical raw I2C writes.
- `hardware-osd-ui`: Replace the Three.js WebGL2 3D blind simulation with a lightweight flat SVG side cross-section showing live room lighting and sun/moon rays, switch Button 2 / Button 3 to KNX short-press (`< 400 ms` = 1 slat step / stop + side-view OSD) and long-press (`>= 400 ms` = full up/down), simplify the rotary knob cycle to the 3 light slots (`desk_brightness`, `led_rgb`, `led_brightness`), and optimize kiosk OSD responsiveness (`v-show` + kiosk CSS transition removal).

## Impact

- **Backend**: `_backend/src/repo/knx-repo.ts`, `_backend/src/services/knx-service.ts`, `_backend/src/services/device-service.ts`, and `_backend/tests/dev-status.test.ts`.
- **Frontend**: `_frontend/smarthub/app/components/blind-3d-viewport.vue`, `_frontend/smarthub/app/components/device-osd-overlay.vue`, `_frontend/smarthub/app/composables/use-device-osd.ts`, `_frontend/smarthub/app/utils/blind-button-controller.ts`, `_frontend/smarthub/app/pages/settings.vue`, `_frontend/smarthub/app/assets/css/theme.css`, and `_frontend/smarthub/tests/blind-osd-controller.test.ts`.
- **Pi Agent**: `hardware/pi-tof-agent/smarthub-tof-agent.py` and `hardware/pi-tof-agent/test_agent.py`.
- **Deployment**: Rebuild/restart the SmartHub server (`backend` + `frontend` containers) and deploy/restart `smarthub-tof-agent.service` + `smarthub-kiosk.service` on `smarthub` Pi.
