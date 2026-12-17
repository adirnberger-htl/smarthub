# weather-forecast Specification

## Purpose

Ensures the weather forecast API and frontend weather widget continuously display valid current and upcoming weather conditions around the clock, including across midnight on always-on kiosk displays.

## Requirements

### Requirement: Rolling 24-hour weather forecast availability
The backend weather forecast service SHALL request at least 2 days of hourly forecast data and return a non-empty rolling 24-hour sequence of 2-hour intervals starting at the current hour (in `Europe/Vienna` time) so that forecasts remain available at every hour of the day, including between 22:00 and 23:59.

#### Scenario: Forecast requested late at night (22:01–23:59)
- **WHEN** a client requests `/api/weather/forecast` at 23:30 Vienna time
- **THEN** the response returns HTTP 200 with a non-empty `forecasts` array starting with the current hour (`23:00`) and continuing in 2-hour increments into the next calendar day (e.g. `01:00`, `03:00`, ...) covering the next 24 hours

#### Scenario: Forecast requested during daytime
- **WHEN** a client requests `/api/weather/forecast` at 14:15 Vienna time
- **THEN** the response returns HTTP 200 with `forecasts[0]` matching the current hour (`14:00`) followed by 2-hour intervals across the next 24 hours

### Requirement: Periodic weather widget refresh
The weather widget SHALL automatically re-fetch weather data on a 10-minute interval while mounted so always-on displays stay current without requiring a manual page reload, and SHALL clean up the refresh timer on unmount.

#### Scenario: Widget remains mounted on kiosk display
- **WHEN** the weather widget stays mounted for 10 minutes
- **THEN** it triggers a fresh weather fetch for the configured location (and active destination, if set) without reloading the page

### Requirement: Explicit empty-forecast fallback
The weather widget SHALL display a visible fallback message instead of rendering a blank card whenever a weather response succeeds with an empty `forecasts` array.

#### Scenario: API returns empty forecasts array
- **WHEN** `/api/weather/forecast` succeeds with `forecasts: []` and no request error
- **THEN** the weather widget displays a visible "Weather data unavailable" status message instead of an empty card
