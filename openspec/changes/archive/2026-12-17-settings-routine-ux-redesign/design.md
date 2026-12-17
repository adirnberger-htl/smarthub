# Design

## Context

See `proposal.md` for motivation and scope. All changes live in the Nuxt 4 frontend (`_frontend/smarthub/app/pages/settings.vue` and optionally minor typing/helpers in `_frontend/smarthub/app/composables/use-routine-comparison.ts`). The existing backend routine CRUD API (`/api/routines`) and route comparison endpoints (`/api/car/route`, `/api/bus/route`) remain unchanged.

Currently:
- `settings.vue` initializes `expandedRoutineId = ref<string | null>(null)` and watches `routines.value` with `if (list.length > 0 && !expandedRoutineId.value) expandedRoutineId.value = list[0].id`, causing any async mutation to `routines` to force-open the first card after a user collapses it.
- `.transport-segment` inside `.routine-card__section` stretches full width without `flex: 1` on `.segment-btn`, and `.segment-btn.active` uses `var(--bg-surface)` on `var(--border-base)` which produces weak contrast in light mode and an inverted/sunken appearance in dark mode.
- `useRoutineComparison` already computes `{ state, carMinutes, transitMinutes, fasterMode, displayText }`, so the integrated button highlight only needs to consume `carMinutes`, `transitMinutes`, `fasterMode`, and `state === 'loading'` directly in the template.
- `settings.vue` contains zero `@media` queries and uses fixed inline `width: 200px` / `min-width: 200px` styles that overflow on mobile viewports (`360px–430px`).

## Goals / Non-Goals

**Goals:**
- Eliminate all accordion snap-back bugs while keeping expansion state predictable on initial load, collapse, create, and delete.
- Make every segmented control unmistakably responsive to taps/clicks in both light and dark themes.
- Embed commute speed comparison directly into the `Public Transport` and `Car` buttons with compact duration badges and a faster-mode visual highlight (zero sentence text).
- Make Settings effortless to use on a phone (`<= 640px`) without regressing desktop layout.

**Non-Goals:**
- No backend API, database, or routing algorithm changes.
- No changes to the dashboard widgets (`BusWidget`, `CarWidget`) or KNX OSD behavior.
- No removal of `useRoutineComparison`'s `displayText` property (keep backwards compatibility with existing unit tests in `tests/routine-comparison.test.ts` where practical).

## Decisions

### 1. Explicit one-time accordion initialization (no reactive reopen)
Track initialization with a boolean `hasInitializedAccordion = ref(false)` (or default all cards to collapsed on load).
- **Choice**: Default all routines to **collapsed** on initial load (and never auto-open in `watch(routines)`). Only `addNewRoutine()` explicitly sets `expandedRoutineId.value = created.id`, and `handleDeleteRoutine(id)` clears `expandedRoutineId.value = null` if the deleted card was open.
- **Alternative considered**: Auto-expanding `routines[0]` once when `hasInitializedAccordion` flips `false -> true`. Starting collapsed is cleaner on mobile (shows all routines at a glance immediately without filling the viewport with one form) and eliminates any race with `useAsyncData` hydration.

### 2. Integrated faster-mode indicator on the Transport Mode buttons
Consume `getRoutineComparison(item.id)` directly inside the two `.segment-btn` elements for `bus` and `car`:
- Each button uses `flex: 1` with icon + label (`Transit` / `Car`) + compact right-aligned metadata:
  - Loading: subtle spinner (`fa-circle-notch fa-spin`)
  - Duration known: compact pill (`13m`, `28m`)
  - Faster option (`fasterMode === 'car'` or `fasterMode === 'bus'`): accent bolt icon (`fa-bolt`) + subtle tinted border/highlight on that button
  - Unavailable route (when the other mode succeeded): subtle muted `—`
- Active button styling:
  - Distinct mode-colored active treatment (emerald tint/border for Transit, blue tint/border for Car) or high-contrast primary fill, with `font-weight: 600` and crisp elevation so light and dark modes both read instantly.
- Remove the `.commute-comparison-indicator` pill from `.accordion-header__meta` to keep headers clean.

### 3. Collapsible "Visibility Window & Alarms" disclosure inside routine card
Track per-routine disclosure state via `expandedAdvancedIds = ref<Record<string, boolean>>({})` (collapsed by default).
- Summary button shows a compact live preview: e.g. `13:54–15:38 · 1 alarm` (or `0 alarms`), rotating chevron on toggle.
- Keeps the primary routine form (Name, Transport Mode, Start/Destination, Active Days, Arrival Time + Auto-Configure) compact enough to fit comfortably on a phone screen.

### 4. Smooth CSS grid accordion transition
Replace raw `v-show="expandedRoutineId === item.id"` with a CSS grid wrapper (`grid-template-rows: 0fr` -> `1fr` with `transition: grid-template-rows 0.22s ease` and `overflow: hidden` on the inner container) so opening/closing feels fluid without needing JS height measurements.

### 5. Consolidated page layout & responsive CSS (`@media (max-width: 640px)`)
- Section order in `activeSection === 'general'`:
  1. **Your Routines**
  2. **Dashboard & Display** (Theme, Clock, Weather City, Cycle Speed)
  3. **System** (single card with divider rows: Hardware Keypad & Knob -> sub-view, Dev Status HUD toggle, Account email + Logout)
- Replace inline `style="width: 200px"` / `min-width: 200px` with semantic CSS classes (`.settings-row`, `.settings-control`, `.transport-segment--mode`) so `@media (max-width: 640px)` can cleanly stack `.settings-row` vertically (`flex-direction: column; align-items: stretch; gap: 10px`) and let controls span `width: 100%`.
- Constrain `.ios-toast` with `max-width: calc(100vw - 32px)` and add an error variant (`toastType: 'success' | 'error'`) to replace `alert()` in `autoConfigure`.

## Risks / Trade-offs

- **[Risk] Starting with all routines collapsed vs. first routine expanded** → Mitigation: Collapsed headers show name, mode, days, and arrival time cleanly, and a single tap expands; newly created routines still auto-expand immediately so the creation flow has zero extra taps.
- **[Risk] CSS `overflow: hidden` on accordion grid wrapper clipping `AddressAutocomplete` or `TimePicker` popups** → Mitigation: Only apply `overflow: hidden` while collapsed (or switch to `overflow: visible` once expanded / after transition) so autocomplete dropdowns and time pickers are never clipped.
- **[Risk] Removing `.commute-comparison-indicator` from header could affect existing tests if any assert header text** → Mitigation: Check `_frontend/smarthub/tests/routine-comparison.test.ts` during apply; keep `calculateCommuteComparison` return shape intact so composable unit tests continue passing.
