# Spec Delta

## Purpose

Synchronizes user settings and routines in real time across all connected SmartHub devices (such as a phone editing Settings on the LAN and a Raspberry Pi kiosk displaying the Dashboard) via Server-Sent Events (SSE) without requiring manual reloads.

## ADDED Requirements

### Requirement: User-scoped SSE broadcast on settings and routine mutations
Whenever an authenticated user successfully updates global settings (`PUT /api/settings`) or creates, updates, or deletes a routine (`POST /api/routines`, `PUT /api/routines/:id`, `DELETE /api/routines/:id`), the backend SHALL emit a corresponding SSE event (`settings-updated` or `routines-updated`) only to active SSE connections belonging to that same user.

#### Scenario: Settings mutation broadcasts to same-user SSE clients only
- **WHEN** User A sends `PUT /api/settings` and both User A's Pi kiosk and User B's browser have open `/api/devices/events` SSE streams
- **THEN** User A's SSE stream receives a `settings-updated` event with a timestamp and optional `originClientId`, and User B's SSE stream receives no event

#### Scenario: Routine create, update, or delete broadcasts to same-user SSE clients
- **WHEN** an authenticated user sends `POST /api/routines`, `PUT /api/routines/:id`, or `DELETE /api/routines/:id`
- **THEN** all active SSE connections for that user receive a `routines-updated` event

### Requirement: Self-echo suppression for originating client
When a frontend client sends a settings or routine mutation, it SHALL attach a per-tab client identifier (`X-SmartHub-Client-Id`), which the backend echoes as `originClientId` in the SSE payload so the originating tab ignores its own sync event and does not overwrite in-progress local edits.

#### Scenario: Editing tab ignores its own mutation echo
- **WHEN** Browser Tab 1 updates a routine with `X-SmartHub-Client-Id: tab-1` and receives the resulting `routines-updated` SSE event with `originClientId: "tab-1"`
- **THEN** Browser Tab 1 does not trigger a redundant `loadFromServer()` reload

#### Scenario: Remote device refreshes immediately on mutation event
- **WHEN** Browser Tab 1 updates a routine with `X-SmartHub-Client-Id: tab-1` and the Pi kiosk (with `tab-2`) receives the `routines-updated` SSE event
- **THEN** the Pi kiosk immediately fetches the updated routines and settings from the server and updates its live dashboard UI

### Requirement: Automatic resynchronization on SSE reconnect
When a frontend client's SSE stream disconnects and later reconnects, the client SHALL reload settings and routines from the server so any changes made while offline are reflected without manual intervention.

#### Scenario: Pi kiosk recovers missed updates after network blip
- **WHEN** the Pi kiosk's SSE connection drops, a user edits a routine from their phone, and the Pi kiosk's SSE connection reconnects
- **THEN** the Pi kiosk automatically reloads settings and routines upon reconnect and displays the updated state
