# Design

## Context

See `proposal.md` for motivation and scope. SmartHub already maintains a single persistent authenticated SSE stream per client at `GET /api/devices/events` (`_backend/src/routers/devices.ts`), opened by `useDeviceOsd()` inside `<DeviceOsdOverlay>` (mounted on every authenticated page in `app.vue`). Meanwhile, `useSettings()` only calls `loadFromServer()` once during initial `useAsyncData('app-settings-load')`.

## Goals / Non-Goals

**Goals:**
- Deliver near-instant (<100ms) live updates of global settings and routines to the Pi kiosk (and any other open SmartHub tab) when edited from another device on the LAN.
- Prevent the editing tab from clobbering its own debounced input state via self-echo suppression.
- Guarantee eventual consistency after transient network/SSH tunnel drops via reconnect resync.

**Non-Goals:**
- No raw SQLite file watcher (`fs.watch`) for out-of-band external SQLite CLI edits.
- No remote internet/VPN exposure (LAN access is handled by binding Nuxt to `--host 0.0.0.0`).
- No separate second SSE endpoint (reusing `/api/devices/events` avoids doubling open connections on the Pi).

## Decisions

### 1. Reuse existing `/api/devices/events` SSE stream with a dedicated `syncEvents` emitter
Create `_backend/src/services/sync-events.ts` exporting a singleton `EventEmitter` (`globalSyncEvents`) with typed helpers `emitSettingsUpdated(userId, originClientId)` and `emitRoutinesUpdated(userId, originClientId)`.
- `devices.ts` subscribes to `globalSyncEvents` inside `GET /api/devices/events`, checks `payload.userId === req.user.id`, and writes `event: settings-updated` / `event: routines-updated` with `{ updatedAt, originClientId }`, cleaning up listeners on `req.on('close')`.
- **Alternative considered**: Adding a separate `/api/sync/events` SSE endpoint. Reusing `/api/devices/events` keeps connection count at 1 per client, avoids extra heartbeat timers, and requires zero new middleware or proxy routes.

### 2. Per-tab `X-SmartHub-Client-Id` header for self-echo suppression
Generate a per-tab random UUID once in client runtime (`getSmartHubClientId()` in `use-smarthub-api.ts`) and send it as `X-SmartHub-Client-Id` on `PUT /api/settings` and `POST/PUT/DELETE /api/routines`.
- Backend reads `req.header('x-smarthub-client-id') || null` and includes it as `originClientId` in the SSE payload.
- Frontend SSE handler in `use-device-osd.ts` checks `payload.originClientId === getSmartHubClientId()`; if equal, ignores the event; otherwise dispatches a browser `CustomEvent('smarthub-sync-updated', { detail: { kind } })` (or directly invokes `useSettings().loadFromServer()`).
- **Alternative considered**: Pushing full settings/routines payloads over SSE instead of triggering `loadFromServer()`. Calling `loadFromServer()` reuses the exact `apiToRoutineItem` normalization already tested in `use-settings.ts`, avoids payload drift, and keeps SSE messages tiny.

### 3. Reconnect resync via `hasConnectedOnce` flag in `connectSse()`
In `use-device-osd.ts`, track `let hasOpenedOnce = false`. On `eventSource.onopen`:
- First open: set `hasOpenedOnce = true` (initial `useAsyncData` already loaded settings).
- Subsequent opens (reconnect after error/drop): trigger `loadFromServer()` once so any edits made during downtime are picked up immediately.

### 4. LAN dev access documentation
Update `docs/hardware-setup.md` Quick-Start command for Nuxt frontend from `npm run dev -- --port 3001` to `npm run dev -- --host 0.0.0.0 --port 3001` so phones on home WiFi can reach `http://<laptop-ip>:3001` directly.

## Risks / Trade-offs

- **[Risk] Rapid routine edits triggering multiple `loadFromServer()` calls on the Pi** → Mitigation: `useSettings` already debounces saves by 500ms on the editing client, and the Pi can coalesce incoming sync events with a short 150ms debounce before calling `loadFromServer()`.
- **[Risk] `X-SmartHub-Client-Id` CORS preflight if frontend talks cross-origin to backend** → Mitigation: Allow `X-SmartHub-Client-Id` in `allowedHeaders` (or rely on default `cors()` which reflects `Access-Control-Request-Headers` when `allowedHeaders` is unset — verified `app.ts` does not restrict `allowedHeaders`).
