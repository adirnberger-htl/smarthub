# Proposal

## Why

When SmartHub settings or routines are edited from another device on the local network (such as a phone or laptop), the SQLite database updates immediately but the Raspberry Pi kiosk display remains stale until manually reloaded because the frontend only loads settings and routines once on mount.

## What Changes

- Add a lightweight backend sync event bus that broadcasts user-scoped `settings-updated` and `routines-updated` events over the existing authenticated SSE stream (`GET /api/devices/events`) whenever settings (`PUT /api/settings`) or routines (`POST/PUT/DELETE /api/routines`) are mutated.
- Include an optional `originClientId` (from an `X-SmartHub-Client-Id` request header) in emitted sync events so the browser tab that originated the write ignores its own echo while all other connected clients (such as the Pi kiosk) refresh immediately.
- Update the frontend SSE listener and `useSettings` composable so receiving a remote `settings-updated` or `routines-updated` event—or reconnecting the SSE stream after a network drop—automatically reloads the latest settings and routines from the server without requiring a manual page reload.
- Document LAN-reachable dev startup (`--host 0.0.0.0`) in `docs/hardware-setup.md` so any phone or laptop on home WiFi can reach SmartHub directly.

## Capabilities

### New Capabilities
- `live-settings-sync`: Real-time multi-device synchronization of user settings and routines over Server-Sent Events (SSE), including user isolation, self-echo suppression, and automatic reconnect resynchronization.

### Modified Capabilities

## Impact

- `_backend/src/services/sync-events.ts` (new lightweight user-scoped EventEmitter for settings/routine mutation events)
- `_backend/src/routers/settings.ts` (emit `settings-updated` on `PUT /api/settings`)
- `_backend/src/routers/routines.ts` (emit `routines-updated` on `POST /api/routines`, `PUT /api/routines/:id`, `DELETE /api/routines/:id`)
- `_backend/src/routers/devices.ts` (forward user-scoped `settings-updated` and `routines-updated` events over `GET /api/devices/events`)
- `_frontend/smarthub/app/composables/use-smarthub-api.ts` (attach per-tab `X-SmartHub-Client-Id` header on mutations)
- `_frontend/smarthub/app/composables/use-device-osd.ts` and `_frontend/smarthub/app/composables/use-settings.ts` (handle remote `settings-updated` / `routines-updated` SSE events and reconnect resync)
- `docs/hardware-setup.md` (document `--host 0.0.0.0` for LAN phone access)
- No database schema changes required.
