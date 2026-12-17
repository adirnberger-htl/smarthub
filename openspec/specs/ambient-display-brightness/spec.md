# ambient-display-brightness Specification

## Purpose

Computes live room-matched display brightness from existing in-memory KNX outdoor lux, blind openness, and room lighting states, and delivers smooth hardware backlight wake fade-in and runtime gliding over HDMI DDC/CI without extra sensors or external API calls.

## Requirements

### Requirement: Zero-I/O KNX ambient brightness calculation
The backend system SHALL compute `targetBrightness` (`0..100`) and an ambient breakdown (`mode`, `score`, `daylightScore`, `artificialScore`, `effectiveLux`, `knxSource`) strictly from in-memory KNX environment (`luxSouth`, `luxWest`, `sunElevation`, `source`), blind states (`blind-south`, `blind-west`), and room light states (`ceiling-light`, `desk-light`, `room-leds`) without issuing outbound network requests or database writes:
- Blind openness SHALL combine height and slat angle as `(1 - heightPos/100) + (heightPos/100) * (1 - slatAngle/100) * 0.45` (defaulting to `0.5` when position is unknown).
- Effective window lux SHALL weight the South window at `1.00` and the West window at `0.45`, mapped logarithmically via `log10(1 + effectiveLux) / log10(1 + 50000)` (or falling back conservatively to `sunElevation` weighted by blind openness when KNX environment `source` is `'fallback'`).
- Artificial room lighting SHALL weight `ceiling-light` at `0.78`, `desk-light` at `0.55 * brightness/100`, and `room-leds` at `0.10 * brightness/100`, combined with daylight via `clamp(max(daylight, artificial) + 0.18 * min(daylight, artificial), 0, 1)` and linearly mapped into `[minBrightness .. maxBrightness]`.
- When `autoBrightnessEnabled` is `false`, `targetBrightness` SHALL equal `manualBrightness` with `mode: "manual"`.

#### Scenario: Pitch-black bedroom at night
- **WHEN** `autoBrightnessEnabled` is `true`, `luxSouth` and `luxWest` are `0`, all room lights are off, and `minBrightness` is `8`
- **THEN** the ambient calculator returns `daylightScore: 0`, `artificialScore: 0`, `score: 0`, and `targetBrightness: 8`

#### Scenario: Nighttime ceiling light or desk lamp turned on
- **WHEN** `autoBrightnessEnabled` is `true`, outdoor lux is `0`, `minBrightness` is `8`, `maxBrightness` is `92`, and `ceiling-light` is ON
- **THEN** the ambient calculator returns `artificialScore: 0.78` and `targetBrightness: 74` (and `desk-light` at `100%` alone yields `artificialScore: 0.55` and `targetBrightness: 54`, while `room-leds` at `100%` alone yields `0.10` and `16`)

#### Scenario: Bright sunny afternoon with blinds open versus closed
- **WHEN** `autoBrightnessEnabled` is `true`, `luxSouth` is `50000`, `luxWest` is `20000`, and both `blind-south` and `blind-west` are fully open (`heightPos: 0`)
- **THEN** `daylightScore` approaches `1.0` and `targetBrightness` approaches `maxBrightness`, whereas lowering both blinds with closed slats (`heightPos: 100, slatAngle: 100`) drops `effectiveLux` and `daylightScore` to `0` and returns `minBrightness`

#### Scenario: Auto-brightness disabled in settings
- **WHEN** `autoBrightnessEnabled` is `false` and `manualBrightness` is `45`
- **THEN** the ambient calculator returns `mode: "manual"` and `targetBrightness: 45` regardless of KNX lux or room lights
