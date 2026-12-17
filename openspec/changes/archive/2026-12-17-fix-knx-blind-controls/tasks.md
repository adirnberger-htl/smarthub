# Tasks

## 1. Backend KNX DPT 9 Blind Decoding, Sync & Deterministic Stepping

- [x] 1.1 Update `_backend/src/repo/knx-repo.ts` (`0/1/64, 65, 70, 71` registered as `9.001`) and `_backend/src/services/knx-service.ts` (`decodeBlindPositionPercent` decoding 2-byte `DPT 9` float `0x1CE2 -> 100%`, `0x14E2 -> 50%`, `0x0000 -> 0%`, plus clean 1-byte `DPT 5.001` `raw / 255 * 100` without `<= 100` cliff; ignore self-originated multicast loopback indications matching `this.physAddr`; space initial startup status reads by `>= 250 ms`; sync `blinds-all` aggregate `heightPos`/`slatPos` from live `blind-west`/`blind-south` updates and broadcast `blinds-all` SSE); verify unit tests for `DPT 9` decoding, loopback filtering, and `blinds-all` aggregate sync pass via `npx tsx --test tests/dev-status.test.ts` in `_backend`.
- [x] 1.2 Remove duplicate `blinds-all` `customStateStore` shadowing in `_backend/src/repo/device-repo.ts`, add optional `steps?: number` (`1..10`) to `DeviceCommandDTO`, update `_backend/src/services/knx-service.ts` (`controlBlind` multi-step `1.007` pulses spaced ~180 ms) and `_backend/src/services/device-service.ts` (support `{ blindAction: 'stepUp' | 'stepDown', steps }`, stop fabricating fake `slatPos` on `blind-west`/`blind-south`, and make zero-delta legacy `{ slatAngle }` a strict no-op); verify unit tests in `_backend/tests/dev-status.test.ts` pass.

## 2. Frontend Hardware OSD Signed-Detent Stepping & Race Fixes

- [x] 2.1 Add optional `steps?: number` to `DeviceCommandDTO` in `_frontend/smarthub/app/composables/use-smarthub-api.ts` and update `_frontend/smarthub/app/composables/use-device-osd.ts` to: accumulate signed `pendingBlindSteps` on `knob_cw`/`knob_ccw` and dispatch `{ blindAction: 'stepDown' | 'stepUp', steps }` after ~250 ms debounce (no-op when `0`), cancel pending blind slat commands before `blinds_up`/`blinds_down` in `triggerAction()`, filter `e.repeat` in `handleKeyDown()`, and sync `blindAngle` strictly from `blinds-all` SSE (with ~1.2s local-step settle window); verify `npx tsc --noEmit` and `npm run build` in `_frontend/smarthub` succeed.

## 3. Live Deployment & Hardware Verification

- [x] 3.1 Deploy updated `_backend` and `_frontend` to Proxmox `CT 100` (`smarthub-ct:/opt/smarthub/`) via rsync + `docker compose up -d --build` (preserving `db/`, `data/`, `.env`), then verify live `GET http://10.42.0.25/api/devices` decodes `blind-west`, `blind-south`, and `blinds-all` accurately (`100%` for `0x1CE2` instead of `11%`) and `GET /api/dev/status` reflects accurate ambient blind openness (`effectiveLux` drops to `0` when blinds are 100% closed).
