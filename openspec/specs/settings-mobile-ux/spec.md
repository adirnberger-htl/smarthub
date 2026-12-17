# settings-mobile-ux Specification

## Purpose

Defines the mobile-first information architecture, responsive layout behavior, consolidated system controls, high-contrast segmented selectors, and non-blocking feedback patterns for the SmartHub Settings page.

## Requirements

### Requirement: Mobile-first Settings page section hierarchy
The Settings page SHALL order its general view sections by task priority: **Your Routines** first, **Dashboard & Display** second, and a single consolidated **System** card third (containing Hardware Keypad & Knob navigation, Developer Status HUD toggle, and SmartHub Account / Logout).

#### Scenario: User opens Settings on a mobile or desktop viewport
- **WHEN** the user navigates to `/settings` (or `/routine-settings`)
- **THEN** the **Your Routines** section appears at the top of the page, followed by **Dashboard & Display**, followed by a single **System** card grouping Hardware Keypad & Knob, Status HUD Overlay, and Account Logout

### Requirement: Responsive phone-friendly Settings layout
The Settings page and its Hardware sub-view SHALL adapt cleanly to mobile viewports (`<= 640px` width) without horizontal overflow, clipped toasts, or crushed labels.

#### Scenario: Dashboard & Display rows stack cleanly on mobile
- **WHEN** the user views Settings on a viewport `<= 640px` wide
- **THEN** outer page padding reduces to compact spacing, setting labels stack above full-width controls without fixed `200px` inline widths, and no horizontal page scrolling occurs

#### Scenario: Routine timing and Hardware rows wrap cleanly on mobile
- **WHEN** the user edits a routine or opens the Hardware Keypad & Knob sub-view on a viewport `<= 640px` wide
- **THEN** Arrival Time + Auto-Configure, Visibility Window time pickers, and Hardware action buttons wrap cleanly onto accessible touch-sized rows, and toast notifications remain constrained within the viewport width

### Requirement: High-contrast segmented controls across Settings
Every segmented control in Settings (Commute Transport Mode, Clock Type, Theme Appearance) SHALL render equal-width buttons (`flex: 1`) inside a properly sized track with an unmistakable active visual state in both light and dark themes.

#### Scenario: User toggles a segmented control in light or dark mode
- **WHEN** the user clicks an inactive option in a segmented control (such as switching between Public Transport and Car, Digital and Analog, or Light/Dark/Auto)
- **THEN** the newly selected button immediately displays a distinct high-contrast active fill/accent styling clearly differentiated from inactive buttons in both light and dark themes

### Requirement: Non-blocking toast feedback for routine actions
Routine configuration actions (including Auto-Configure validation errors and network failures) SHALL communicate status and errors via non-blocking toast notifications rather than native browser `alert()` dialogs.

#### Scenario: Auto-Configure invoked without required addresses
- **WHEN** the user clicks Auto-Configure on a routine missing a start address or destination
- **THEN** the system displays a non-blocking toast message explaining what is missing and does not trigger a blocking `alert()` dialog
