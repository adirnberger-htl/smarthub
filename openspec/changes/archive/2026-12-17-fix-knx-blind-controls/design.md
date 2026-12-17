# Design

## Context

See `proposal.md` for live KNX bus capture evidence from `smarthub-ct`. Captured raw telegrams from actuator `1.2.2`:
- `0/1/70` (`blind-west` height): `0x1CE2` → KNX `DPT 9` = `100.00%` (old `UInt16BE / 65535 * 100` gave `11%`)
- `0/1/71` (`blind-west` slat): `0x1CE2` → KNX `DPT 9` = `100.00%` (old gave `11%`; `~45%` gave `7%`)
- `0/1/64` (`blind-south` height): `0x1CE2` → KNX `DPT 9` = `100.00%` (old gave `11%`)
- `0/1/65` (`blind-south` slat): `0x1CE2` → KNX `DPT 9` = `100.00%` (old gave `11%`)

Additionally, firing all 4 `c.read()` calls with 0 ms delay caused `1.2.2` to answer only 2 of 4 GAs; spacing reads `300 ms` apart returned all 4/4 responses cleanly.

## Goals / Non-Goals

**Goals:**
- Decode `0/1/64, 65, 70, 71` accurately as KNX `DPT 9` 2-byte floats (`0..100%`) so both blind UI and ambient auto-brightness see real blind openness.
- Make rotary knob blind slat stepping deterministic, proportional, and always in the exact direction turned (`CW = stepDown/close`, `CCW = stepUp/open`).
- Eliminate race conditions (`stepStop` aborting `move`, multicast self-loopback clobbering `lastAction`, `blind-west` overwriting `blinds-all`, `e.repeat` button spam).

**Non-Goals:**
- Reprogramming ETS / actuator `1.2.2` to add new absolute `DPT 5.001` slat write GAs (works cleanly with existing `0/1/28` move + `0/1/36` step/stop GAs).

## Decisions

### 1. Proper `DPT 9` 2-Byte Float Decoder (`_backend/src/services/knx-service.ts` + `knx-repo.ts`)
- **Decision:** Register `0/1/64, 65, 70, 71` with `dpt: '9.001'` (2-byte float) and replace `decodeTwoBytePosition(buf)` with `decodeBlindPositionPercent(buf)`:
  - `buf.length === 2`: decode KNX `DPT 9` 2-byte float (`sign = (u16 & 0x8000) !== 0`, `exp = (u16 >> 11) & 0x0f`, `mant = sign ? -(~u16 & 0x07ff) - 1 : (u16 & 0x07ff)`, `val = 0.01 * mant * Math.pow(2, exp)`), clamp & round to `0..100`.
  - `buf.length === 1`: decode standard `DPT 5.001` (`Math.round((buf[0] / 255) * 100)`), removing the broken `raw <= 100` cliff.
- **Why:** Verified directly against live `0x1CE2` → `100%` from actuator `1.2.2`, and cleanly handles `0x0000` (`0%`), `0x14E2` (`50%`), `0x1CE2` (`100%`), plus 1-byte `DPT 5.001` actuators.

### 2. Spaced Startup Reads & Multicast Self-Loopback Filter (`knx-service.ts`)
- **Decision:**
  - In `requestInitialStatuses()`, space `read()` calls by `250 ms` (instead of rapid burst) so actuator `1.2.2` answers all 4 blind status GAs cleanly at startup.
  - In `handleIndicationPacket()`, drop any indication where `cemi.srcAddress?.toString() === this.physAddr` (`1.2.6`) so outgoing writes looped back by multicast do not corrupt `lastAction` to `'stop'`.

### 3. Unified `blinds-all` Aggregate & Deterministic Multi-Step `stepUp`/`stepDown`
- **Decision:**
  - Whenever `blind-west` or `blind-south` receives a real `posHeight` or `posSlat` bus update, recompute `blinds-all`'s `heightPos` and `slatPos` as the average of known individual blinds (`blind-west`, `blind-south`) and emit `blinds-all` SSE (`device-state`). Remove `blinds-all` duplicate `customStateStore` entry in `device-repo.ts` so `stateStore` is the single source of truth.
  - Extend `DeviceCommandDTO` with optional `steps?: number` (integer clamped `1..20`, default `1`) for `stepUp` / `stepDown`. In `knx-service.ts`, `controlBlind(id, 'stepUp'|'stepDown', steps)` enqueues `steps` throttled `1.007` telegrams (spaced ~180–200 ms so the blind actuator reliably registers each slat step pulse!).
  - For legacy `{ slatAngle }` calls on `device-service.ts`: compute `delta = clampedAngle - currentAngle`. If `delta === 0`, return current state immediately without sending any KNX telegram. If non-zero, send `Math.max(1, Math.min(20, Math.round(Math.abs(delta) / 5)))` steps in the matching direction — and do **not** fabricate fake `slatPos` on `blind-west`/`blind-south` (let real `DPT 9` bus status confirm physical position).

### 4. Frontend OSD Signed-Detent Tracking & Race Cancellation (`use-device-osd.ts`)
- **Decision:**
  - Track `pendingBlindSteps` (signed integer: `+1` per CW detent, `-1` per CCW detent) whenever turning the knob in `blind_angle` mode, with a snappier `250 ms` debounce timer.
  - On debounce fire (or explicit flush on `knob_press` / hide): if `pendingBlindSteps !== 0`, send `{ blindAction: pendingBlindSteps > 0 ? 'stepDown' : 'stepUp', steps: Math.abs(pendingBlindSteps) }` and reset `pendingBlindSteps = 0`. If `0`, send nothing.
  - In `triggerAction()` before `blinds_up` or `blinds_down`: **cancel** (clear timer + reset `pendingBlindSteps = 0`) any pending blind slat command instead of flushing it, while still flushing unrelated pending light commands!
  - In `applySingleDeviceState()`: sync `state.value.blindAngle` ONLY from `dev.id === 'blinds-all'` (not `blind-west`), and skip overwriting while `pendingBlindSteps !== 0` or within `1.2s` after a local knob step so the 3D preview doesn't jitter mid-turn while the actuator finishes stepping and reporting back on `0/1/71`.
  - In `handleKeyDown()`: return early if `e.repeat` is true.

## Risks / Trade-offs

- **Multi-step `1.007` pulse spacing (~180 ms per step)** → If spaced too fast (< 80 ms), KNX actuators merge pulses or treat them as one step; ~180 ms matches standard blind actuator slat-step timing (5 steps ≈ 0.9 s). Cap `steps` at `10` per single HTTP command so a huge wild spin never queues a 20-second burst.
- **Actuator `0/1/71` feedback latency (~1–2s after stepping stops)** → Suppressing `blinds-all` SSE overwrite for ~1.2s after local knob stepping prevents visual snap-back while still syncing to true physical slat position right after the actuator settles.

## Migration Plan

1. Update `_backend` (`knx-repo.ts`, `knx-service.ts`, `device-repo.ts`, `device-service.ts`, unit tests).
2. Update `_frontend` (`use-smarthub-api.ts`, `use-device-osd.ts`), run typecheck + build.
3. Deploy to Proxmox `CT 100` (`smarthub-ct`), verify `GET /api/devices` reports accurate `DPT 9` blind percentages (`100%` instead of `11%`) and accurate `ambient.effectiveLux` blind openness, and test OSD blind knob stepping + `up`/`down` cleanly.
