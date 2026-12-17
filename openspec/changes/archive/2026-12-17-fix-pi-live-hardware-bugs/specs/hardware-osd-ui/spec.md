# Spec Delta

## MODIFIED Requirements

### Requirement: Physical USB Keypad and Rotary Knob Input Handling
The frontend SHALL listen for global USB HID keyboard/rotary-encoder `keydown` and `keyup` events (ignoring `event.repeat` key-hold repeats and events while typing in a text input) and map them to 6 physical buttons (with KNX wall-switch short/long-press handling on Button 2 and Button 3 for window blinds), a rotary knob click (`knob_press`), and rotary knob clockwise/counter-clockwise increments (`knob_cw`, `knob_ccw`) controlling the 3 ordered light configuration slots (`desk_brightness`, `led_rgb`, `led_brightness`).

#### Scenario: Direct light and blind action buttons (single press)
- **WHEN** the user single-presses Button 1 (Main Light), Button 4 (Desk Lamp), or Button 5 (Room LEDs)
- **THEN** the frontend immediately (`0ms` delay) dispatches the corresponding `POST /api/devices/:id` toggle command (`ceiling-light`, `desk-light`, `room-leds`) and displays the center-screen OSD notification
- **WHEN** the user short-presses and releases Button 2 (Blinds Up) or Button 3 (Blinds Down) in less than `400 ms`
- **THEN** the frontend acknowledges press-down immediately (`0 ms`), previews the expected slat step in the standalone side-view blind OSD (amber target pin + dashed ghost blades while blue real indicator stays synced to `0/1/71`), dispatches the first single tap immediately (`0 ms` leading edge) with `{ "blindAction": "stepUp" | "stepDown", "steps": 1 }`, queues any rapid follow-up taps behind a `200 ms` actuator-spacing gate into a single consolidated multi-step burst (canceling opposing taps, discarding on long-press `>= 400 ms`), guarantees reaching `0°` (`0%`) or `90°` (`100%`) extremes via conservative `0/1/36` overdrive plus up to 2 finishing slat nudges if `0/1/71` falls short (without rolling the curtain up via `0/1/28`), and plays the smooth compositor-only target-to-real reconcile transition only after the entire queue finishes and `0/1/71` bus feedback settles
- **WHEN** the user holds Button 2 (Blinds Up) or Button 3 (Blinds Down) for at least `400 ms`
- **THEN** the frontend dispatches `POST /api/devices/blinds-all` with `{ "blindAction": "up" | "down" }` immediately at `400 ms` while held, displays the Moving UP/DOWN toast, and does not emit an extra step on subsequent `keyup`

#### Scenario: Group Light Configuration Mode with Button 2 and Rotary Knob
- **WHEN** the user presses Button 6 (Smart Light Scene Memory) while at least one room light (`ceiling-light`, `desk-light`, or `room-leds`) is currently ON
- **THEN** the frontend snapshots and persists the current `on`, `brightness`, and `rgb` state of all three room lights, dispatches commands to switch all active room lights OFF, and displays the center-screen OSD notification indicating the scene was saved and all lights were switched OFF
- **WHEN** the user presses Button 6 while all room lights (`ceiling-light`, `desk-light`, and `room-leds`) are currently OFF and a saved light scene snapshot exists
- **THEN** the frontend dispatches commands to restore each room light to its saved `on`, `brightness`, and `rgb` state and displays the center-screen OSD notification indicating the saved light scene was restored

#### Scenario: Individual Light Configuration via Switch-On + Knob or Double Press
- **WHEN** the user presses the rotary knob (`knob_press`) while a `TOAST` notification is active on screen
- **THEN** the OSD flushes any pending debounced rotary command immediately, dismisses the active toast, and returns to idle state without entering slot configuration mode
- **WHEN** the user presses the rotary knob (`knob_press`) while the OSD is idle
- **THEN** the OSD opens the first slot in the user's configured 3-slot light knob order (default: `1. desk_brightness`, `2. led_rgb`, `3. led_brightness`) in global cycle mode, displaying the 3-segment vertical side progress rail
- **WHEN** the user presses the rotary knob (`knob_press`) again while in Slot 1 or Slot 2 in global cycle mode
- **THEN** the OSD flushes any pending debounced rotary command immediately, advances to the next slot in the configured 3-slot order, updates the active indicator on the vertical side progress rail, and resets the auto-hide timer
- **WHEN** the user presses the rotary knob (`knob_press`) while in Slot 3 (the final slot on the rail) in global cycle mode
- **THEN** the OSD flushes any pending debounced rotary command immediately, exits configuration mode, and hides the overlay immediately
- **WHEN** the user presses the rotary knob (`knob_press`) while in a standalone single-control slot (`blind_angle` or `desk_brightness`)
- **THEN** the OSD flushes any pending debounced rotary command immediately, exits configuration mode, and hides the overlay immediately without cycling to other device slots
- **WHEN** the user presses the rotary knob (`knob_press`) while in standalone `room-leds` mode
- **THEN** the OSD flushes any pending debounced rotary command immediately, toggles between `led_rgb` and `led_brightness` on the first press without displaying the global side progress rail, and exits configuration mode and hides the overlay immediately on the second press

#### Scenario: Blind Slat Angle Configuration via Blind Move + Knob or Double Press
- **WHEN** the user turns the rotary knob (`knob_cw` or `knob_ccw`) while in one of the 3 light configuration slots (`desk_brightness`, `led_rgb`, `led_brightness`)
- **THEN** the OSD increments or decrements that slot's parameter (`desk-light` brightness `0–100%`, `room-leds` RGB hue `0–360°`, or `room-leds` brightness `0–100%`), updates the local visual HUD immediately (`0ms` latency) while guarding against stale in-flight SSE overwrites, dispatches commands via a leading-edge + `120 ms` throttled trailing dispatcher so physical lights track knob movement smoothly, and resets the auto-hide timer
- **WHEN** the rotary throttle trailing timer elapses after knob rotation stops
- **THEN** the frontend dispatches the final settled `POST /api/devices/:id` light parameter value if not already sent
- **WHEN** the user turns the rotary knob while the standalone `blind_angle` side-view OSD or a `blinds-all` / `ceiling-light` `TOAST` notification is visible
- **THEN** the OSD ignores the knob turn because window blinds are controlled exclusively via Buttons 2 & 3 and the ceiling light has no dimmer
- **WHEN** the user presses the rotary knob (`knob_press`), cycles slots, or the OSD is hidden while a debounced rotary command is pending
- **THEN** the frontend immediately flushes and dispatches the pending command (`0ms` delay) before transitioning state
- **WHEN** the user turns the rotary knob while a device `TOAST` notification is visible for `desk-light` (when ON) or `room-leds` (when ON)
- **THEN** the OSD immediately transitions into a standalone control session for that device (`desk_brightness` for desk light, or the first configured LED slot for `room-leds`) with the side progress rail completely hidden, and applies the knob adjustment
- **WHEN** the user turns the rotary knob while the OSD is hidden/idle
- **THEN** the OSD opens Slot 1 of the configured 3-slot light order in global cycle mode with the vertical side progress rail visible, and applies the knob adjustment

#### Scenario: Cancel pending blind slat step before full blind move
- **WHEN** Button 2 or Button 3 is held across the `400 ms` threshold or window focus is lost (`blur`) before release
- **THEN** the hold recognizer cancels any pending short-press step so no conflicting `stepUp`/`stepDown` telegram aborts a full `up`/`down` blind movement

#### Scenario: Ignore keyboard auto-repeat on physical buttons
- **WHEN** the user holds down a USB keypad button and the OS generates `keydown` events with `event.repeat === true`
- **THEN** the OSD ignores the repeated `keydown` events so duplicate KNX commands are not fired and hold timing remains accurate

### Requirement: Theme-Aware On-Screen Display (OSD) Visual Feedback and Auto-Hide
The frontend SHALL display a large, center-screen floating OSD HUD styled with SmartHub's Light and Dark mode CSS variables (`theme.css`) whenever a physical button is pressed or the rotary knob is pressed/turned, keeping the OSD pre-mounted (`v-show`) and disabling heavy fade/scale/shadow transitions in kiosk mode (`html[data-kiosk="true"]`) for instant Raspberry Pi 2B responsiveness, featuring a subtle vertical side progress rail for the 3 light knob slots, and SHALL automatically hide the overlay after inactivity.

#### Scenario: Compact toast pill vs expanded rotary configuration card in Light and Dark mode
- **WHEN** the OSD is visible in `TOAST` mode
- **THEN** the overlay renders centered on screen (`top: 50%; left: 50%; transform: translate(-50%, -50%)`) as a compact single notification card with the side rail completely hidden, using `--bg-surface`, `--text-primary`, `--border-base`, and `--shadow-overlay` in both `:root` (light) and `[data-theme="dark"]` (dark) themes
- **WHEN** the OSD is active in global cycle mode across the 3 light knob slots (`desk_brightness`, `led_rgb`, `led_brightness`)
- **THEN** the right edge of the HUD displays a 3-segment vertical progress rail highlighting the active slot index (`1` to `3`), the header eyebrow displays `SLOT X OF 3 • <SLOT_NAME>`, and a smooth auto-hide countdown bar counts down after interaction ceases
- **WHEN** the OSD is active in standalone device configuration mode (including the blind side-view triggered by short-pressing Button 2 or Button 3)
- **THEN** the HUD completely hides the vertical side progress rail, allows the active component and slider to expand full-width across the card, and displays a clean header eyebrow with the active control name without "SLOT X OF 3" numbering

### Requirement: Configurable USB Key Bindings
The frontend SHALL provide default key bindings for the 6 buttons, rotary knob click (`knob_press`), and rotary knob rotation (`knob_cw` / `knob_ccw`), allow the user to rebind each action by pressing the physical USB button/knob in Settings, and allow the user to reorder the 3 light rotary knob configuration slots (migrating legacy 4-slot `localStorage` arrays containing `blind_angle` cleanly).

#### Scenario: Learn custom USB keycode in Settings
- **WHEN** the user selects an OSD hardware action (including Button 1–6, Knob Click, Knob CW, or Knob CCW) in Settings and presses a physical button or turns/clicks the knob on the USB keypad
- **THEN** the frontend captures `KeyboardEvent.code`, persists the updated keymap in `localStorage`, and uses it for subsequent hardware OSD triggers

#### Scenario: Reorder the 4 rotary knob configuration slots in Settings
- **WHEN** the user reorders the 3 light knob configuration slots (`Desk Light Brightness`, `LED Strip RGB Color`, `LED Strip Brightness`) in Settings (or loads a legacy 4-slot array containing `blind_angle`)
- **THEN** the frontend normalizes and persists the 3-slot light order in `localStorage` and uses that sequence when cycling slots via `knob_press` and rendering the vertical side progress rail

## REMOVED Requirements

### Requirement: Three.js 3D Window Blind Slat and KNX Daylight Simulation
**Reason**: Three.js requires a WebGL 2 (OpenGL ES 3.0) context, which fails fatally on the Raspberry Pi 2B kiosk's VideoCore IV GPU (`vc4`, OpenGL ES 2.0 only) and renders an empty black canvas.
**Migration**: Replaced by the WebGL-free `2.5D SVG Window Blind Slat and KNX Daylight Simulation` side cross-section rendered in `blind-3d-viewport.vue`.

## ADDED Requirements

### Requirement: 2.5D SVG Window Blind Slat and KNX Daylight Simulation
The frontend SHALL render a clean, decluttered, WebGL-free flat SVG side cross-section window scene in `blind_angle` mode styled with SmartHub Light and Dark theme CSS variables (`--blind-vp-*` in `theme.css`), depicting the outdoor sky (`OUTSIDE`) with the sun/moon weather icon and compact sun elevation readout (`°`), a framed window cross-section with 6 compositor-only CSS-rotated Venetian blind louver blades rotating cleanly from `0°` (open) to `90°` (closed), dual-layer real-vs-target feedback (solid blades & blue bar synced strictly to `0/1/71`, dashed ghost blades & amber pin for tapped targets with smooth compositor-only reconcile), live interior room lighting reflecting `ceiling-light`, `desk-light`, and `room-leds` (`ROOM`), and directional sunlight or moonlight rays driven by KNX weather telemetry without cluttered bottom telemetry pills (`Lights ON/OFF`, outdoor/indoor lux badges). The scene SHALL freeze reactive updates when the OSD is hidden so it runs smoothly on Raspberry Pi 2B Chromium (without WebGL) and maintains clear visual contrast in both Light and Dark themes and in both bright daylight and zero-lux nighttime conditions.

#### Scenario: Real-time 2.5D slat tilt and light transmission on rotary knob turn
- **WHEN** the OSD is in `blind_angle` mode on either desktop or Raspberry Pi 2B kiosk and the user short-presses Button 2/3 or bus feedback updates `slatAngle`
- **THEN** the SVG side cross-section louver blades smoothly rotate (`0°–90°`) without requiring WebGL, dynamically narrowing or widening the transmitted light rays and updating the simulated interior illumination and telemetry badges

#### Scenario: Sun angle, sky palette, rain, and night legibility driven by KNX weather station telemetry
- **WHEN** the OSD renders the side cross-section blind simulation with live KNX environment telemetry (`sunElevation`, `sunAzimuth`, `luxWest`, `luxSouth`, `raining`) and live room lights (`ceiling-light`, `desk-light`, `room-leds`)
- **THEN** during daytime (`sunElevation > 0°`) the outdoor palette, sun disc position, and ray angles follow `sunElevation` with beam intensity scaled by outdoor lux and slat openness; when `raining` is true rain streaks appear on the outdoor side; when `ceiling-light`, `desk-light`, or `room-leds` are ON their live glow illuminates the `ROOM` half; and during nighttime (`sunElevation <= 0°`, `lux = 0`) the scene renders a legible moonlit sky and crisp louver blades so the viewport never appears as a solid black box
