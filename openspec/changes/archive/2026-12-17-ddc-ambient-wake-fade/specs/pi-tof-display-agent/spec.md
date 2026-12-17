# Spec Delta

## ADDED Requirements

### Requirement: HDMI DDC/CI wake fade-in and runtime brightness gliding
The Pi ToF display agent SHALL control hardware display brightness via HDMI DDC/CI (`VCP 0x10`, `0..100` on `/dev/i2c-2` address `0x37`) without blocking local ~10 Hz ToF polling or disrupting `GPIO 17` if DDC/CI I2C calls fail:
- Immediately before driving `GPIO 17` OFF for sleep or manual off (when `wakeFadeEnabled` is true), the agent SHALL write `VCP 0x10 = 0` so the display boots dark on the next power-on.
- Whenever `GPIO 17` transitions from OFF to ON and `wakeFadeEnabled` is true, the agent SHALL enforce `VCP 0x10 = 0` once DDC/CI becomes responsive (~1.0s), hold `0` until backlight ignition (~2.35s after 12V ON), and then ramp `VCP 0x10` smoothly from `0` to `targetBrightness` over `wakeFadeDurationMs` in ~50 ms non-blocking steps, cancelling immediately if `GPIO 17` turns OFF early (such as during an aborted `PRE_WAKE`).
- While the display is ON and not in a wake fade, the agent SHALL smoothly glide `VCP 0x10` toward `targetBrightness` whenever `|targetBrightness - currentBrightness| >= 3` (or immediately when `targetBrightness` reaches `0` or `100`), and report `currentBrightness` in its `POST /api/dev/tof` telemetry payloads.

#### Scenario: Display sleeps and wakes with smooth hardware fade
- **WHEN** the display turns OFF with `wakeFadeEnabled: true`, later turns ON into `ACTIVE` with `targetBrightness: 38` and `wakeFadeDurationMs: 1000`
- **THEN** the agent dims `VCP 0x10` to `0` before cutting 12V, holds `0` until ~2.35s after 12V ON, and smoothly ramps `VCP 0x10` from `0` to `38` over ~1000 ms without triggering any OSD bar

#### Scenario: Pre-wake aborts before backlight ignition
- **WHEN** the display turns ON into `PRE_WAKE` and aborts back to OFF at `2000 ms`
- **THEN** the agent cancels the scheduled wake fade before `2.35s` so `VCP 0x10` remains `0` and the panel stays completely dark with zero flash

#### Scenario: Room lighting changes while display is awake
- **WHEN** the display is awake at `currentBrightness: 10` and the backend updates `targetBrightness` to `74` after the ceiling light turns on
- **THEN** the agent glides `VCP 0x10` smoothly from `10` to `74` and reports the updated `currentBrightness` in telemetry, while ignoring small `< 3` target fluctuations to avoid brightness hunting

#### Scenario: DDC/CI bus temporarily unavailable
- **WHEN** `/dev/i2c-2` raises an `OSError` during a DDC/CI write
- **THEN** the agent logs a rate-limited warning and continues running ToF presence detection and `GPIO 17` switching normally
