# Spec Delta

## MODIFIED Requirements

### Requirement: Commute mode speed comparison indicator in routine configuration
The system SHALL integrate driving and public transit travel time comparison directly into each routine's **Public Transport / Car** segmented mode selector rather than displaying a separate verbose text pill in the accordion header. Comparison fetches SHALL remain scoped strictly to changes in routing parameters (`startAddress`, `destination`, `arrivalTime`), SHALL maintain isolated debounce timers per routine without cancelling sibling routine requests, and SHALL persist resolved coordinates to the routine model ONLY when coordinates were newly geocoded.

#### Scenario: Car is faster than public transport
- **WHEN** a routine has resolved start and destination coordinates and car travel duration is shorter than public transit duration by at least 2 minutes for the target arrival time
- **THEN** both mode buttons display their compact duration in minutes (e.g. `13m` on Car, `28m` on Public Transport) and the Car button receives a faster-mode visual highlight (accent indicator / bolt icon) with no extra explanatory sentence text

#### Scenario: Public transport is faster than car
- **WHEN** a routine has resolved start and destination coordinates and public transit duration is shorter than car travel duration by at least 2 minutes for the target arrival time
- **THEN** both mode buttons display their compact duration in minutes and the Public Transport button receives a faster-mode visual highlight (accent indicator / bolt icon) with no extra explanatory sentence text

#### Scenario: Both travel modes have similar duration
- **WHEN** driving and public transit durations are within 1 minute of each other
- **THEN** both mode buttons display their compact duration in minutes without highlighting either option as faster

#### Scenario: Unresolved coordinates or unavailable route
- **WHEN** start address or destination address is empty, or one of the transport modes returns no valid route
- **THEN** any available mode displays its compact duration while an unavailable mode displays a subtle muted placeholder or omits duration without showing verbose error text or throwing errors

#### Scenario: Debounced comparison and coordinate reuse
- **WHEN** the user updates arrival time or address fields in routine settings
- **THEN** comparison requests reuse stored `startCoords` and `destCoords` without redundant geocoding, and network comparison requests are debounced

#### Scenario: Multi-routine independent comparison execution
- **WHEN** multiple routines exist with configured addresses in Routine Settings
- **THEN** each routine's commute comparison executes independently with its own debounce timer, ensuring every routine displays its calculated comparison without starvation or cancellation by sibling routines

#### Scenario: Coordinate persistence occurs only on newly resolved coordinates
- **WHEN** routine comparison resolves coordinates that match already cached coordinates
- **THEN** no routine update or persistence event is triggered, preventing cyclical re-renders and recursive network requests

### Requirement: Structured accordion routine list presentation in settings
The Routine Settings interface SHALL present routines in an accordion layout featuring compact summary card headers and smoothly expandable configuration panels. Routine expansion state SHALL respect explicit user collapse actions and SHALL NOT snap back open on subsequent routine data updates, saves, or deletions.

#### Scenario: Collapsed routine card header display
- **WHEN** a routine card is in a collapsed state
- **THEN** its header displays the expand/collapse chevron pointing right, the routine name, transport mode badge, active days badge, and target arrival time in a compact row without a Delete button or verbose comparison text pill

#### Scenario: Toggling accordion expansion
- **WHEN** a user clicks on a collapsed routine card header
- **THEN** the selected routine smoothly expands to reveal its editing controls while other routines collapse, and its header toggle chevron rotates to point downward

#### Scenario: Collapsing an expanded routine card
- **WHEN** a user collapses an expanded routine card by clicking its header, including when subsequent background routine updates, saves, or comparison coordinate persistence occur
- **THEN** the routine editing controls are hidden, the toggle chevron rotates back to pointing right, and the routine card remains collapsed without automatically snapping open

#### Scenario: Creating a new routine expands only the newly created card
- **WHEN** the user clicks `+ New Routine`
- **THEN** the newly created routine card expands automatically while previously existing routine cards remain collapsed

#### Scenario: Deleting a routine from inside the expanded card
- **WHEN** the user opens a routine card and clicks Delete inside the card body
- **THEN** the routine is removed and remaining routine cards stay collapsed without snapping another card open

#### Scenario: Collapsible Visibility Window and Alarms disclosure
- **WHEN** a user expands a routine card
- **THEN** Dashboard Visibility Window and Linked Alarms are grouped inside a collapsible summary row (showing active window and alarm count, e.g. `13:54–15:38 · 1 alarm`) that expands on tap to edit individual times and alarms

#### Scenario: Inline or header routine name customization
- **WHEN** a user updates a routine's name
- **THEN** the updated name is immediately reflected in the routine's accordion header and persisted to the routine model
