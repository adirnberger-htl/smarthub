# Proposal

## Why

SmartHub's KNX blind controls (`KZ West`) currently snap back to `~7–11%` and execute semi-random or backwards physical blind movements. Live KNX bus capture from actuator `1.2.2` on `smarthub-ct` proved that `0/1/64`, `0/1/65`, `0/1/70`, and `0/1/71` transmit **2-byte `DPT 9.xxx` floats** (`0x1CE2` = `100.00%`), which `decodeTwoBytePosition()` was dividing by `65535` (crushing `100%` to `11%` and `~45%` to `7%` — also breaking ambient auto-brightness's blind-openness calculation). Combined with `blind-west` / `blinds-all` state split-brain, a `delta >= 0` direction bug, single-pulse 700ms debouncing, un-awaited flush races between `0/1/36` (`stepStop`) and `0/1/28` (`move`), and multicast self-loopback, blind behavior becomes erratic.

## What Changes

- **Fix KNX Blind Position Decoding & Bus Sync (`knx-control`):**
  - Replace the broken `UInt16BE / 65535` heuristic in `decodeTwoBytePosition()` (`_backend/src/services/knx-service.ts`) with proper `DPT 9.xxx` 2-byte float decoding (`0.01 * mantissa * 2^exponent`, clamped `0..100`) and clean 1-byte `DPT 5.001` (`raw / 255 * 100`, removing the `raw <= 100` discontinuity cliff).
  - Space startup KNX status read requests (`~250–300 ms` apart) so actuator `1.2.2` replies to all four blind status GAs (`0/1/64`, `0/1/65`, `0/1/70`, `0/1/71`) reliably.
  - Ignore self-originated KNX multicast loopback indications (`cemi.srcAddress === physAddr`) so outgoing `0/1/36` writes do not overwrite `lastAction` to `'stop'`.
  - Derive `blinds-all` `heightPos` and `slatAngle` cleanly from live `blind-west` / `blind-south` `DPT 9` bus feedback (eliminating stale split-brain state), stop fabricating fake `slatPos` values in RAM without bus confirmation, support explicit relative multi-step blind commands (`{ blindAction: 'stepUp' | 'stepDown', steps?: number }` with throttled `1.007` pulses), and treat `delta === 0` on legacy `slatAngle` payloads as a strict no-op.
- **Fix Hardware OSD Blind Input & Race Conditions (`hardware-osd-ui`):**
  - Track signed relative knob detents for `blind_angle` and dispatch explicit `{ blindAction: 'stepUp' | 'stepDown', steps }` commands (proportional to actual knob turns, immune to split-brain direction inversion and zero-delta false moves).
  - Cancel pending debounced blind slat knob commands before executing `up`/`down` blind moves (`triggerAction`) so a stale `0/1/36` (`stepStop`) telegram can never land 50ms after `0/1/28` (`move`) and abort blind travel.
  - Filter `event.repeat` in global USB keypad `keydown` handling so holding a physical button does not spam duplicate commands.
  - Sync OSD `blindAngle` from `blinds-all` (only when the user is not mid-rotation) rather than mixing raw `blind-west` SSE events into `blinds-all`.

## Capabilities

### New Capabilities
<!-- None — this fixes existing KNX blind control and hardware OSD capabilities. -->

### Modified Capabilities
- `knx-control`: Accurate `DPT 9.xxx` 2-byte float blind position decoding, spaced startup status reads, self-loopback filtering, synchronized `blinds-all` status derivation, and deterministic relative `stepUp`/`stepDown` multi-step execution without zero-delta false moves.
- `hardware-osd-ui`: Explicit signed-detent blind slat stepping (`stepUp`/`stepDown` + `steps`), cancellation of pending slat commands before `up`/`down` moves, `event.repeat` key filtering, and clean `blinds-all` SSE sync.

## Impact

- **Backend (`_backend`):** `_backend/src/services/knx-service.ts`, `_backend/src/repo/knx-repo.ts`, `_backend/src/repo/device-repo.ts`, `_backend/src/services/device-service.ts`, plus unit tests in `_backend/tests/dev-status.test.ts` (also immediately fixes `ambient-brightness.ts` blind openness accuracy!).
- **Frontend (`_frontend/smarthub`):** `_frontend/smarthub/app/composables/use-smarthub-api.ts`, `_frontend/smarthub/app/composables/use-device-osd.ts`.
- **Live Systems:** Deploy updated `_backend` & `_frontend` to Proxmox `CT 100` (`smarthub-ct`) and verify live `GET /api/devices` shows accurate `100%` (from `0x1CE2`) instead of `11%`, plus accurate ambient brightness blind openness.
