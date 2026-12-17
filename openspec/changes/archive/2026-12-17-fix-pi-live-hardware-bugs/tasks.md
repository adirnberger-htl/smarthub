# Tasks

## 1. KNX Desk Light Dimming Protocol (`0/0/96` & `0/0/95`)

- [x] 1.1 Update `dimGA` registration in `_backend/src/repo/knx-repo.ts` and `controlLight` / `handleIncomingTelegram` in `_backend/src/services/knx-service.ts` to encode/decode `0/0/96` as `DPT 5.004` (raw `0..100`) and omit the trailing `switchGA = ON` telegram when `brightness > 0` (keeping `dimGA = 0` + `switchGA = false` when `brightness === 0` or `on === false`). Verify with targeted tests covering `brightness: 5`, `75`, `100`, `0`, `{ on: true, brightness: 35 }`, and incoming `0/0/96` raw byte `40` in `_backend/tests/dev-status.test.ts`.

## 2. Calibrated Zero-Lock KNX Blind Commands

- [x] 2.1 Calibrate legacy `slatAngle` step calculation in `_backend/src/services/device-service.ts` to the empirically measured `~10.5%/step` (`1..10` pulses, zero-delta no-op, no blocking lock or fabricated `slatPos`) while keeping instant `up`/`down`/`stop`/`stepUp`/`stepDown` dispatch in `_backend/src/services/knx-service.ts`. Verify with `_backend/tests/dev-status.test.ts`.

## 3. Pi Agent HDMI DDC/CI Brightness Scaling (`0..38`)

- [x] 3.1 Add `DDC_MAX_RAW_DEFAULT = 38`, `TOF_DDC_MAX_RAW` env parsing (`1..100`), `scale_logical_to_raw_brightness` / `scale_raw_to_logical_brightness`, raw-write deduplication (`_last_written_raw` reset on close/error/power-off), and out-of-range raw readback handling to `DdcBrightnessController` in `hardware/pi-tof-agent/smarthub-tof-agent.py`. Verify with expanded `unittest` cases in `hardware/pi-tof-agent/test_agent.py`.

## 4. Flat SVG Side-View Blind Viewport, KNX Short/Long-Press Buttons & 3-Slot Light Knob

- [x] 4.1 Rewrite `_frontend/smarthub/app/components/blind-3d-viewport.vue` as a zero-WebGL, zero-gradient flat SVG side cross-section (`OUTSIDE | 6 rotating louvers | ROOM`) with live `ceiling-light`, `desk-light`, and `room-leds` interior illumination and KNX sun/moon rays, and optimize kiosk OSD responsiveness via `v-show` in `_frontend/smarthub/app/components/device-osd-overlay.vue` and `html[data-kiosk="true"]` rules in `_frontend/smarthub/app/assets/css/theme.css`. Verify zero `three` import and clean Nuxt build (`npm --prefix _frontend/smarthub run build`).
- [x] 4.2 Add `_frontend/smarthub/app/utils/blind-button-controller.ts` (`BLIND_LONG_PRESS_MS = 400`, `normalizeKnobSlotOrder`), wire `keydown`/`keyup`/`blur` short/long-press blind control (`< 400ms` = 1 step/stop + standalone side-view OSD; `>= 400ms` = full up/down) and 3-slot light knob cycle (`desk_brightness`, `led_rgb`, `led_brightness`) + SSE settle guard in `_frontend/smarthub/app/composables/use-device-osd.ts` and `_frontend/smarthub/app/pages/settings.vue`. Verify unit tests in `_frontend/smarthub/tests/blind-osd-controller.test.ts` pass via `npm --prefix _frontend/smarthub test`.

## 5. Build, Deploy & Live Hardware Verification

- [x] 5.1 Run full backend (`dev-status.test.ts`), frontend (`npm --prefix _frontend/smarthub test` and `build`), Pi agent (`python3 -m unittest hardware/pi-tof-agent/test_agent.py`), and `openspec validate fix-pi-live-hardware-bugs`, deploy updated backend/frontend containers to the SmartHub server (`<backend-ip>`) and `smarthub-tof-agent.py` + `smarthub-kiosk.service` on `smarthub` Pi (`<pi-ip>`), and verify live feel on hardware: (a) desk light dims smoothly `0 -> 5 -> 50 -> 100 -> 0` without flash, (b) Pi DDC/CI stays within `0..38` with monotonic `0..100%` brightness, (c) Button 2/3 short press steps/stops with instant flat side-view OSD and long press moves full up/down, and (d) rotary knob cycles cleanly across the 3 light slots.
