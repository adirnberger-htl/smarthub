# kiosk-cursor-hiding Specification

## Purpose

Provides an application-level kiosk mode that reliably hides the mouse cursor across all UI elements and client-side routes when running SmartHub on a headless Wayland/X11 kiosk display.

## Requirements

### Requirement: Query-driven kiosk mode with session persistence
The frontend SHALL activate kiosk mode when loaded with `?kiosk=1`, preserve query parameters across initial authentication and dashboard redirects so `?kiosk=1` is not lost before hydration, persist the active state in `sessionStorage` across client-side route navigations (such as `/login` to `/`), and deactivate and clear the persisted state when loaded with `?kiosk=0`.

#### Scenario: Kiosk launches with ?kiosk=1 and navigates after login
- **WHEN** the browser opens `http://localhost:3000/login?kiosk=1` (or hits an auth/dashboard redirect with `?kiosk=1`) and subsequently navigates to `/`
- **THEN** `?kiosk=1` is preserved across redirects and kiosk mode remains active on `/` even after the query parameter is no longer present in the URL

#### Scenario: Developer disables kiosk mode
- **WHEN** a browser with persisted kiosk mode opens `http://localhost:3000/?kiosk=0`
- **THEN** kiosk mode is deactivated and cleared from `sessionStorage`, restoring normal cursor visibility

#### Scenario: Standard browser session without kiosk query
- **WHEN** a user opens `http://localhost:3000/` in a normal browser session without `?kiosk=1`
- **THEN** kiosk mode is inactive and normal cursor styles are preserved

### Requirement: Global cursor hiding in kiosk mode
While kiosk mode is active, the frontend SHALL set `data-kiosk="true"` on the root `<html>` element and apply a global CSS rule (`cursor: none !important`) across all descendants so the browser hides the pointer surface.

#### Scenario: Cursor suppressed across interactive elements
- **WHEN** kiosk mode is active and the page renders buttons, inputs, links, or map containers
- **THEN** `html[data-kiosk="true"]` and all descendant elements compute `cursor: none`

### Requirement: Low-power GPU rendering optimizations in kiosk mode
While `html[data-kiosk="true"]` is active, the frontend SHALL disable GPU-heavy CSS effects (`backdrop-filter`, widget animations and icon filters, and weather/quote/OSD fade transitions) and throttle `BusWidget` timeline auto-scroll updates (32ms interval) to sustain smooth rendering on low-power Raspberry Pi displays.

#### Scenario: Heavy visual effects disabled in kiosk mode
- **WHEN** the dashboard renders under `html[data-kiosk="true"]`
- **THEN** `backdrop-filter` is disabled globally, decorative widget animations/filters and fade transitions are suppressed, and `BusWidget` throttles scroll animation steps to 32ms
