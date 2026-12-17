# Spec Delta

## MODIFIED Requirements

### Requirement: HDMI DDC/CI wake fade-in and runtime brightness gliding
The Pi ToF display agent SHALL control hardware display brightness via HDMI DDC/CI (`VCP 0x10` on `/dev/i2c-2` address `0x37`) without blocking local ~10 Hz ToF polling or disrupting `GPIO 17` if DDC/CI I2C calls fail:
- The DDC/CI controller SHALL scale logical brightness (`0..100%`) linearly onto the panel's verified non-wrapping hardware VCP range `0..max_raw` (default `max_raw = 38`, configurable via `TOF_DDC_MAX_RAW`, clamped `1..100`) on writes, reverse-scale hardware readbacks from `0..max_raw` back into logical `0..100%`, and deduplicate consecutive identical raw VCP writes (unless forced) to avoid redundant I2C traffic.
- Immediately before driving `GPIO 17` OFF for sleep or manual off (when `wakeFadeEnabled` is true), the agent SHALL write logical `0%` (raw `VCP 0x10 = 0`) so the display boots dark on the next power-on.
- Whenever `GPIO 17` transitions from OFF to ON and `wakeFadeEnabled` is true, the agent SHALL enforce logical `0%` (raw `0`) once DDC/CI becomes responsive (~1.0s), hold `0%` until backlight ignition (~2.35s after 12V ON), and then ramp logical brightness smoothly from `0%` to `targetBrightness` over `wakeFadeDurationMs` in ~50 ms non-blocking steps, cancelling immediately if `GPIO 17` turns OFF early (such as during an aborted `PRE_WAKE`).
- While the display is ON and not in a wake fade, the agent SHALL smoothly glide logical brightness toward `targetBrightness` whenever `|targetBrightness - currentBrightness| >= 3` (or immediately when `targetBrightness` reaches `0` or `100`), and report logical `currentBrightness` (`0..100`) in its `POST /api/dev/tof` telemetry payloads.

#### Scenario: Linear logical-to-raw DDC/CI brightness scaling prevents panel wraparound
- **WHEN** `TOF_DDC_MAX_RAW` is `38` (default) and the agent sets logical brightness to `0%`, `50%`, and `100%`
- **THEN** the DDC/CI controller writes raw `VCP 0x10` values `0`, `19`, and `38` respectively (never writing `39+` which wraps the `LH-F25B-CV1` backlight back to dark), and reports logical `currentBrightness` as `0`, `50`, and `100`

#### Scenario: Consecutive logical steps mapping to the same raw VCP value skip redundant I2C writes
- **WHEN** `TOF_DDC_MAX_RAW` is `38` and a fade steps through logical `50%` (raw `19`) followed by logical `51%` (raw `19`) without `force=True`
- **THEN** the DDC/CI controller writes raw `19` once on the bus, skips the duplicate I2C write for `51%`, and still updates logical state monotonically

#### Scenario: Display sleeps and wakes with smooth hardware fade
- **WHEN** the display turns OFF with `wakeFadeEnabled: true`, later turns ON into `ACTIVE` with `targetBrightness: 38` and `wakeFadeDurationMs: 1000`
- **THEN** the agent dims `VCP 0x10` to raw `0` before cutting 12V, holds `0` until ~2.35s after 12V ON, and smoothly ramps logical brightness from `0%` to `38%` (raw `0` to `14`) over ~1000 ms without triggering any OSD bar or wraparound flash

#### Scenario: Pre-wake aborts before backlight ignition
- **WHEN** the display turns ON into `PRE_WAKE` and aborts back to OFF at `2000 ms`
- **THEN** the agent cancels the scheduled wake fade before `2.35s` so `VCP 0x10` remains raw `0` and the panel stays completely dark with zero flash

#### Scenario: Room lighting changes while display is awake
- **WHEN** the display is awake at `currentBrightness: 10` and the backend updates `targetBrightness` to `74` after the ceiling light turns on
- **THEN** the agent glides logical brightness smoothly from `10%` to `74%` (raw `4` to `28`) and reports the updated logical `currentBrightness` in telemetry, while ignoring small `< 3` target fluctuations to avoid brightness hunting

#### Scenario: DDC/CI bus temporarily unavailable
- **WHEN** `/dev/i2c-2` raises an `OSError` during a DDC/CI write
- **THEN** the agent logs a rate-limited warning and continues running ToF presence detection and `GPIO 17` switching normally
