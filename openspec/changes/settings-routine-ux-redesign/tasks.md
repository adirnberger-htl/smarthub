# Tasks

## 1. Routine Accordion State & Interaction Fixes

- [x] 1.1 Remove the reactive auto-reopen watcher in `_frontend/smarthub/app/pages/settings.vue` so routines start collapsed, stay collapsed across background comparison/save updates, expand only newly created routines in `addNewRoutine()`, and clear `expandedRoutineId` without opening another card in `handleDeleteRoutine()`; verify by toggling close/create/delete in the running app and confirming no snap-back occurs
- [x] 1.2 Replace `v-show` on `.routine-card__body` with a smooth CSS grid-row accordion transition that uses `overflow: visible` when expanded (preventing `AddressAutocomplete` / `TimePicker` dropdown clipping); verify smooth expand/collapse animation and unobstructed dropdowns
- [x] 1.3 Move the routine `Delete` action out of `.accordion-header__actions` into a dedicated footer row inside the expanded `.routine-card__body`, and group `Dashboard Visibility Window` + `Linked Alarms` into a collapsible summary disclosure (`expandedAdvancedIds` showing window & alarm count, e.g. `13:54–15:38 · 1 alarm`); verify collapsed header has no Delete button and advanced disclosure expands/collapses cleanly
- [x] 1.4 Replace blocking `alert()` calls in `autoConfigure()` with non-blocking toast notifications (supporting success and error visual variants); verify missing-address and error cases show a toast instead of `window.alert`

## 2. Integrated Transport Mode Comparison & High-Contrast Segmented Controls

- [x] 2.1 Remove `.commute-comparison-indicator` from `.accordion-header__meta` in `_frontend/smarthub/app/pages/settings.vue` and integrate `getRoutineComparison(item.id)` (`carMinutes`, `transitMinutes`, `fasterMode`, `state === 'loading'`) directly inside the `Public Transport` and `Car` `.segment-btn` buttons with compact duration pills (`13m`, `—`) and a faster-mode visual highlight (`fa-bolt` + accent highlight, zero sentence text); verify in both light and dark modes
- [x] 2.2 Fix `.transport-segment` and `.segment-btn` / `.segment-btn.active` styles across all Settings segmented controls (Transport Mode, Clock Type, Theme Appearance) so buttons share width evenly (`flex: 1`) with clear, high-contrast active styling in both light and dark themes; verify clicking every segmented control produces an immediate unmistakable visual change
- [x] 2.3 Run existing frontend unit tests (`npm test` in `_frontend/smarthub`) and verify `tests/routine-comparison.test.ts` continues to pass without regressions

## 3. Mobile-First Page Reorganization & Responsive Layout

- [x] 3.1 Reorder general Settings sections in `_frontend/smarthub/app/pages/settings.vue` to: (1) **Your Routines**, (2) **Dashboard & Display**, and (3) a single consolidated **System** card combining Hardware Keypad & Knob navigation, Developer Status HUD Overlay toggle, and SmartHub Account (showing logged-in email when available + Logout); verify section order and all actions work
- [x] 3.2 Replace inline fixed `width: 200px` / `min-width: 200px` styles with semantic CSS classes and add `@media (max-width: 640px)` responsive rules covering `.settings-page` padding, stacked `.settings-row` label/control layouts, wrapping Arrival + Auto-Configure and Visibility TimePicker rows, touch-friendly day pills, Hardware sub-view rows, and viewport-constrained `.ios-toast`; verify zero horizontal overflow at `375px` mobile width and clean desktop layout at `1280px`

## 4. End-to-End Verification

- [x] 4.1 Run frontend build/typecheck (`npm run build` or `npx nuxi typecheck` in `_frontend/smarthub`) and `openspec validate settings-routine-ux-redesign` to confirm zero TypeScript, build, or spec validation errors
