# Proposal

## Why

Routine configuration in Settings currently suffers from disruptive state bugs (collapsed routines snap back open whenever background comparison updates or saves occur), a visually broken Transit/Car segmented toggle whose active state is nearly indistinguishable, a verbose header comparison pill that clutters the accordion header, and a desktop-only layout with zero responsive breakpoints that makes configuring SmartHub from a phone cramped and error-prone.

## What Changes

- Fix the routine accordion state bug where `watch(routines)` re-opens the first routine after the user collapses it, and ensure creating or deleting a routine updates expansion cleanly without unexpected jumps.
- Replace the verbose commute comparison text pill in the routine accordion header with an integrated visual comparison directly inside the `Public Transport` / `Car` segmented control (compact duration badges + faster-mode highlight icon/ring, zero sentence text).
- Fix segmented control styling globally across Settings (Transport Mode, Clock Type, Theme) so buttons fill evenly (`flex: 1`) with clear, high-contrast active states in both light and dark themes.
- Reorder and declutter the Settings page for mobile-first configuration:
  - Move **Your Routines** to the top of Settings as the primary task.
  - Keep **Dashboard & Display** second with responsive label-over-control stacking on small screens.
  - Consolidate **Hardware & Input**, **Developer & Diagnostics**, and **Account / Logout** into a single compact **System** card.
- Move the routine **Delete** action out of the collapsed accordion header into the bottom of the expanded routine card to prevent accidental taps on mobile.
- Tuck **Visibility Window & Alarms** inside a collapsible summary row within the expanded routine card (displaying a compact summary like `13:54–15:38 · 1 alarm` while collapsed) since Auto-Configure populates both.
- Replace blocking native `alert()` calls in `autoConfigure` with non-blocking toast notifications, and add smooth accordion expand/collapse transitions.
- Add mobile-responsive layout rules (`@media (max-width: 640px)`) across both the main Settings view and the Hardware Keypad & Knob sub-view, including non-clipping toast bounds and touch-friendly targets.

## Capabilities

### New Capabilities
- `settings-mobile-ux`: Mobile-first Settings page structure (Routines first, Dashboard & Display second, consolidated System card), responsive layout rules for phone viewports, high-contrast segmented controls, and non-blocking feedback toasts.

### Modified Capabilities
- `routine-route-fetching`: Update commute comparison presentation from a verbose text pill in the accordion header to an integrated highlight and compact duration display on the Transit/Car segmented control, and refine accordion expansion/collapse, delete placement, and advanced timing disclosure requirements.

## Impact

- `_frontend/smarthub/app/pages/settings.vue` (layout restructure, accordion state fix, integrated transport comparison buttons, collapsible timing/alarms disclosure, responsive CSS, toast error handling)
- `_frontend/smarthub/app/composables/use-routine-comparison.ts` (minor helper/type alignment if needed; existing comparison calculation and caching logic reused)
- `_frontend/smarthub/tests/` (update/add unit tests for routine comparison & settings accordion behavior where applicable)
- No backend API or database schema changes required.
