# Tasks

## 1. Backend Sync Event Bus & SSE Broadcast

- [ ] 1.1 Create `_backend/src/services/sync-events.ts` with a typed singleton `EventEmitter` (`globalSyncEvents`) exposing `emitSettingsUpdated(userId, originClientId)` and `emitRoutinesUpdated(userId, originClientId)`, plus a unit test in `_backend/tests/sync-events.test.ts` verifying user-scoped emission and `originClientId` payload propagation (`npx tsx --test tests/sync-events.test.ts` passes)
- [ ] 1.2 Emit `settings-updated` in `_backend/src/routers/settings.ts` (`PUT /api/settings`) and `routines-updated` in `_backend/src/routers/routines.ts` (`POST /api/routines`, `PUT /api/routines/:id`, `DELETE /api/routines/:id`), reading `X-SmartHub-Client-Id` from request headers; verify via unit test or live curl check
- [ ] 1.3 Forward `settings-updated` and `routines-updated` events in `_backend/src/routers/devices.ts` (`GET /api/devices/events`) only when `payload.userId === req.user.id`, cleaning up both listeners on `req.on('close')`; verify SSE stream receives events for matching user and ignores other users

## 2. Frontend Client ID, SSE Listener & Reconnect Resync

- [ ] 2.1 Add a per-tab `getSmartHubClientId()` helper in `_frontend/smarthub/app/composables/use-smarthub-api.ts` and attach `X-SmartHub-Client-Id` header on settings and routine mutation requests (`updateSettings`, `createRoutine`, `updateRoutine`, `deleteRoutine`); verify request headers include the client ID
- [ ] 2.2 Listen for `settings-updated` and `routines-updated` events in `_frontend/smarthub/app/composables/use-device-osd.ts` (`connectSse()`), ignore events whose `originClientId` matches `getSmartHubClientId()`, coalesce remote events (150ms debounce) to invoke `useSettings().loadFromServer()`, and trigger `loadFromServer()` on SSE reconnect (`hasOpenedOnce`); verify via frontend unit tests (`npm test` in `_frontend/smarthub`)

## 3. LAN Dev Access Docs & End-to-End Verification

- [ ] 3.1 Update `docs/hardware-setup.md` Quick-Start Nuxt dev command to include `--host 0.0.0.0` so phones on home WiFi can reach Settings directly; verify command matches `docker-compose.yaml`
- [ ] 3.2 Run backend tests (`npx tsx --test tests/sync-events.test.ts tests/dev-status.test.ts`), frontend tests & build (`npm test && npm run build` in `_frontend/smarthub`), and `openspec validate live-settings-sync` to confirm zero errors
