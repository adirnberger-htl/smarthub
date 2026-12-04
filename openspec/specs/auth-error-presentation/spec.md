# auth-error-presentation Specification

## Purpose

Provides structured API error classification and clean, user-friendly error presentation on the SmartHub login and registration page so users always see clear explanations of what went wrong without raw HTTP client strings or internal error dumps.

## Requirements

### Requirement: API errors are classified without leaking raw HTTP client strings
Failed API requests SHALL be normalized into structured errors that distinguish between server-provided validation/auth errors, unreachable/proxy failures, offline network failures, and unexpected server errors, and SHALL NOT pass raw HTTP client error strings (such as `[POST] "/api/auth/register": 500 Internal Server Error`) as user-facing error messages.

#### Scenario: Backend returns structured JSON error
- **WHEN** an API endpoint responds with an HTTP error status and a JSON body containing an `error` string (e.g., `401` with `{ "error": "Invalid credentials" }`)
- **THEN** the normalized error preserves the HTTP status and surfaces the server-provided error message

#### Scenario: Proxy or server returns non-JSON 5xx error
- **WHEN** an API request fails with a `500`, `502`, `503`, or `504` status and no JSON `error` field (such as a dev proxy failure)
- **THEN** the normalized error is classified as an unreachable/server failure with a safe generic message and never exposes the raw request method, URL, or HTTP status string

#### Scenario: Browser cannot reach the network
- **WHEN** an API request fails before receiving an HTTP response (network error / offline)
- **THEN** the normalized error is classified as a network error with a safe generic message

### Requirement: Login and registration page displays clear, human-readable errors only
The login and registration page SHALL display only human-readable error messages to the user, styled as a clear error alert for general failures and inline field errors for field-specific failures, without showing technical HTTP details, endpoints, or status codes in the UI.

#### Scenario: Backend is unreachable during login or registration
- **WHEN** a user submits the login or registration form and the backend cannot be reached
- **THEN** the page displays a styled error alert telling the user the server could not be reached and to try again later
- **AND** no raw HTTP method, endpoint path, or `500 Internal Server Error` string is displayed

#### Scenario: Duplicate email on registration routes to email field
- **WHEN** a user submits the registration form with an email that is already registered (`409` with `Email already registered`)
- **THEN** the page displays "This email is already registered" directly under the Email input and highlights the Email field

#### Scenario: Invalid credentials on login displays general alert
- **WHEN** a user submits the login form with an incorrect email or password (`401` with `Invalid credentials`)
- **THEN** the page displays "Email or password incorrect" in the general error alert

### Requirement: Login and registration form clears stale errors and sets appropriate autocomplete
The login and registration form SHALL clear a field's error when the user edits that field and SHALL set the password field's `autocomplete` attribute to `new-password` in registration mode and `current-password` in login mode.

#### Scenario: User edits a field with an active error
- **WHEN** an inline error is shown for the Email, Name, or Password field and the user types into that field
- **THEN** that field's inline error and any stale general error are cleared immediately

#### Scenario: User switches between login and register modes
- **WHEN** the user toggles to register mode
- **THEN** the password input uses `autocomplete="new-password"`
- **AND** when toggled back to login mode, the password input uses `autocomplete="current-password"`
