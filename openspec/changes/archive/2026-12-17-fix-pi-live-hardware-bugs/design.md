# Design

## Context

Live hardware testing on the Raspberry Pi 2B kiosk (`smarthub`) and `KZ West` KNX actuators exposed four distinct protocol, driver, and UX issues (see `proposal.md` — Why):

1. **Desk Dimmer (`0/0/96` + `0/0/95`)**: `knx-service.ts` wrote `0/0/96` as `DPT 5.001` (multiplying `0..100` by `2.55`), saturating a dimmer that expects raw `0..100` (`DPT 5.004`) at input `40` (`40 * 2.55 = 102`), and then immediately sent `switchGA (0/0/95) = ON`, triggering 100% switch-on recall when dimming up from OFF (`0 -> 5`).
2. **LH-F25B-CV1 HDMI DDC/CI Brightness (`VCP 0x10`)**: Empirical hardware testing confirmed raw `VCP 0x10` values `0..38` map monotonically to `0..~99–100%` real panel brightness, whereas `39` and `40` wrap back to near-zero brightness (~0–2%).
3. **Raspberry Pi 2B VideoCore IV (`vc4`) GPU**: Chromium logs `ContextResult::kFatalFailure: ES3 is blocklisted/disabled/unsupported by driver` for Three.js WebGL 2, and complex 3D/gradient/fade transitions lag on the 900 MHz ARMv7 CPU + GLES2 GPU.
4. **KNX Blind Slat Control (`0/1/36` `DPT 1.007` + `0/1/28` `DPT 1.008` + `0/1/71`/`0/1/65` `DPT 9`)**: Actuator `1.2.2` only exposes relative `~9.5°` (`~10.5%`) step pulses (no absolute-slat write GA). Closed-loop target control requires multi-second UI locks and still hits physical step quantization (`±4.75°` + backlash). Matching the physical KNX wall switch (`short press < 400ms` = 1 step / mid-travel stop; `long press >= 400ms` = full UP / DOWN) eliminates locks and gives instant tactile control + mid-travel stopping.

## Goals / Non-Goals

**Goals:**
- Make `desk-light` dim linearly from `0%` to `100%` without a `0 -> 5` full-brightness flash.
- Keep HDMI DDC/CI brightness reads, writes, wake fades, and runtime glides monotonic across `0..100%` logical brightness by mapping cleanly to hardware `0..38` (configurable via `TOF_DDC_MAX_RAW`).
- Render a razor-sharp, zero-gradient flat SVG side cross-section (`OUTSIDE | 6 rotating louvers | ROOM`) with live room lighting (`ceiling-light`, `desk-light`, `room-leds`) and instant kiosk OSD opening (`v-show` + kiosk transition removal).
- Match physical KNX wall-switch ergonomics on Buttons 2 & 3 (short press = 1 step / stop + live side-view OSD; long press `>= 400 ms` = full up/down) and keep the rotary knob dedicated to the 3 light slots (`desk_brightness`, `led_rgb`, `led_brightness`).

**Non-Goals:**
- Closed-loop multi-second automatic slat positioning or input locking (explicitly replaced by authentic KNX short/long-press wall-switch control after live usability testing).
- Programming new ETS group addresses on actuator `1.2.2`.

## Decisions

### 1. Desk Dimmer Protocol (`DPT 5.004` + Omit Trailing `switchGA = ON`)
- **Decision**: Encode and decode `0/0/96` as `'5.004'` (raw 1-byte `0..100`). When `brightness > 0 && on !== false`, send only `dimGA` (`'5.004'`) without a trailing `switchGA = ON`; when `brightness === 0 || on === false`, send `dimGA = 0` (`'5.004'`) and `switchGA = false` (`'1.001'`).

### 2. Linear Logical-to-Raw Scaling inside `DdcBrightnessController`
- **Decision**: Translate logical `0..100%` <-> raw `0..max_raw` (default `TOF_DDC_MAX_RAW = 38`, clamped `1..100`) at the hardware boundary in `DdcBrightnessController`, skip consecutive identical raw writes unless forced, reset raw cache on `close()` / error / power-off, and treat raw readbacks `> max_raw` as `None` so the first tick forces a clean scaled write.

### 3. Flat Side-View Cross-Section SVG + Kiosk Zero-Lag OSD
- **Decision**: Replace Three.js (and heavy gradients/filters) in `blind-3d-viewport.vue` with a minimal flat SVG side cross-section (`OUTSIDE | window glass + 6 rotating louver blades | ROOM`) showing live sun/moon rays and live `ceiling-light`, `desk-light`, and `room-leds` interior lighting. Pre-mount the OSD via `v-show` in `device-osd-overlay.vue` and disable fade/scale/shadow transitions under `html[data-kiosk="true"]` in `theme.css` so opening/closing the OSD on Pi 2B is instantaneous.

### 4. Authentic KNX Short/Long-Press Blind Buttons & 3-Slot Light Knob
- **Decision**: Implement `createBlindButtonController` (`BLIND_LONG_PRESS_MS = 400`) in `_frontend/smarthub/app/utils/blind-button-controller.ts` wired to `keydown`/`keyup`/`blur` in `use-device-osd.ts`:
  - Release `< 400 ms` -> dispatches `{ blindAction: 'stepUp' | 'stepDown', steps: 1 }` immediately (tilting 1 physical step or stopping moving blinds mid-travel) and displays the standalone side-view blind OSD updating live from `0/1/71` / `0/1/65` SSE.
  - Hold `>= 400 ms` -> fires `{ blindAction: 'up' | 'down' }` immediately while held and suppresses short-press on release.
  - Remove `blind_angle` from `DEFAULT_KNOB_SLOT_ORDER` (leaving 3 light slots: `desk_brightness`, `led_rgb`, `led_brightness`) and normalize legacy 4-slot `localStorage` values via `normalizeKnobSlotOrder`.
  - Guard `desk-light` and `room-leds` against mid-turn SSE overwrites (`650 ms` settle guard) and widen light rotary debounce to `1000 ms` (`idleWaitMs = 1300 ms`).

## Risks / Trade-offs

- **Key-up missed on window blur**: If focus leaves Chromium while holding Button 2/3, a stuck hold could fire `up`/`down`. → **Mitigation**: `window` `blur` listener calls `cancelAll()` to abort pending timers cleanly.
- **Legacy `localStorage` 4-slot knob order**: Existing browser profiles may store `blind_angle` in `smarthub_osd_slot_order`. → **Mitigation**: `normalizeKnobSlotOrder()` strips `blind_angle` automatically and preserves the user's relative ordering of the 3 light slots.
- **Pi Chromium saved window bounds**: Pre-EDID boots can leave stale non-1080p bounds in `Preferences`. → **Mitigation**: `/usr/local/bin/smarthub-kiosk-start.sh` explicitly passes `--start-fullscreen --start-maximized --window-position=0,0 --window-size=1920,1080`.
