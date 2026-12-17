import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { selectForecastIntervals, type OpenMeteoHourly } from '../src/repo/weather-repo.js';

function buildTwoDayHourly(day1: string, day2: string): OpenMeteoHourly {
  const time: string[] = [];
  const temperature_2m: number[] = [];
  const apparent_temperature: number[] = [];
  const weather_code: number[] = [];
  const cloud_cover: number[] = [];
  const wind_speed_10m: number[] = [];
  const is_day: number[] = [];

  const days = [day1, day2];
  for (let d = 0; d < days.length; d++) {
    for (let h = 0; h < 24; h++) {
      const idx = d * 24 + h;
      const hh = String(h).padStart(2, '0');
      time.push(`${days[d]}T${hh}:00`);
      temperature_2m.push(5 + (idx % 10));
      apparent_temperature.push(3 + (idx % 10));
      weather_code.push(h % 2 === 0 ? 0 : 61);
      cloud_cover.push(h >= 6 && h <= 18 ? 10 : 80);
      wind_speed_10m.push(12);
      is_day.push(h >= 7 && h <= 17 ? 1 : 0);
    }
  }

  return {
    time,
    temperature_2m,
    apparent_temperature,
    weather_code,
    cloud_cover,
    wind_speed_10m,
    is_day,
  };
}

describe('selectForecastIntervals', () => {
  it('returns 2-hour intervals starting at floored current hour during daytime (14:15 Vienna)', () => {
    const hourly = buildTwoDayHourly('2026-07-15', '2026-07-16');
    // 14:15 Europe/Vienna (CEST = UTC+2) -> 12:15Z
    const now = new Date('2026-07-15T12:15:00Z');

    const result = selectForecastIntervals(hourly, now);

    assert.equal(result.length, 12);
    assert.equal(result[0].time, '2026-07-15T14:00');
    assert.equal(result[1].time, '2026-07-15T16:00');
    assert.equal(result[5].time, '2026-07-16T00:00');
    assert.equal(result[11].time, '2026-07-16T12:00');
    assert.equal(result[0].weatherDescription, 'Clear sky');
    assert.equal(result[0].conditions.sunny, true);
  });

  it('returns non-empty rolling 24h intervals late at night after 22:00 crossing midnight (23:30 Vienna)', () => {
    const hourly = buildTwoDayHourly('2026-12-04', '2026-12-05');
    // 23:30 Europe/Vienna (CET = UTC+1) -> 22:30Z
    const now = new Date('2026-12-04T22:30:00Z');

    const result = selectForecastIntervals(hourly, now);

    assert.equal(result.length, 12);
    assert.equal(result[0].time, '2026-12-04T23:00');
    assert.equal(result[1].time, '2026-12-05T01:00');
    assert.equal(result[2].time, '2026-12-05T03:00');
    assert.equal(result[11].time, '2026-12-05T21:00');
    assert.equal(result[0].weatherCode, 61);
    assert.equal(result[0].conditions.rain, true);
  });

  it('handles exact hour boundaries including midnight (00:00 Vienna)', () => {
    const hourly = buildTwoDayHourly('2026-12-04', '2026-12-05');
    // 00:00:00 Europe/Vienna (CET = UTC+1) -> 2026-12-03T23:00:00Z
    const midnight = new Date('2026-12-03T23:00:00Z');
    const resultMidnight = selectForecastIntervals(hourly, midnight);

    assert.equal(resultMidnight.length, 12);
    assert.equal(resultMidnight[0].time, '2026-12-04T00:00');
    assert.equal(resultMidnight[11].time, '2026-12-04T22:00');

    // Exact 14:00:00 Europe/Vienna (CET = UTC+1) -> 13:00:00Z
    const exactHour = new Date('2026-12-04T13:00:00Z');
    const resultExact = selectForecastIntervals(hourly, exactHour);

    assert.equal(resultExact.length, 12);
    assert.equal(resultExact[0].time, '2026-12-04T14:00');
    assert.equal(resultExact[11].time, '2026-12-05T12:00');
  });

  it('returns empty array when hourly payload is empty', () => {
    const empty: OpenMeteoHourly = {
      time: [],
      temperature_2m: [],
      apparent_temperature: [],
      weather_code: [],
      cloud_cover: [],
      wind_speed_10m: [],
      is_day: [],
    };
    assert.deepEqual(selectForecastIntervals(empty, new Date('2026-12-04T22:30:00Z')), []);
  });
});
