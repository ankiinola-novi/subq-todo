import { describe, it, expect } from 'vitest';
import {
  asDate,
  combineLocalDateTime,
  formatDuration,
  formatDurationShort,
  formatTimeUntil,
  fromDateTimeLocalValue,
  toDateInputValue,
  toDateTimeLocalValue,
  toTimeInputValue,
  calendarDaysBetween,
} from '../../src/utils/date.js';

describe('date utilities', () => {
  it('rejects invalid dates', () => {
    expect(asDate('not a date')).toBeNull();
    expect(asDate('')).toBeNull();
    expect(asDate(undefined)).toBeNull();
  });

  it('round-trips local datetime input values', () => {
    const local = new Date(2026, 6, 4, 9, 5, 0, 0);
    const value = toDateTimeLocalValue(local);
    expect(value).toBe('2026-07-04T09:05');
    expect(fromDateTimeLocalValue(value)).toBe(local.toISOString());
  });

  it('round-trips date and time inputs', () => {
    const local = new Date(2026, 11, 20, 17, 30);
    expect(toDateInputValue(local)).toBe('2026-12-20');
    expect(toTimeInputValue(local)).toBe('17:30');
    expect(combineLocalDateTime('2026-12-20', '17:30')).toBe(local.toISOString());
  });

  it('rejects impossible local dates instead of rolling them over', () => {
    expect(fromDateTimeLocalValue('2026-02-31T10:00')).toBeNull();
    expect(fromDateTimeLocalValue('2026-13-01T10:00')).toBeNull();
    expect(fromDateTimeLocalValue('nope')).toBeNull();
  });

  it('formats durations', () => {
    expect(formatDuration(30)).toBe('30 minutes');
    expect(formatDuration(90)).toBe('1 hour 30 minutes');
    expect(formatDuration(1500)).toBe('1 day 1 hour');
    expect(formatDurationShort(1500)).toBe('1d 1h');
    expect(formatDurationShort(45)).toBe('45m');
  });

  it('describes time until a deadline', () => {
    const now = new Date('2026-12-17T12:00:00Z');
    expect(formatTimeUntil('2026-12-17T14:15:00Z', now)).toBe('in 2h 15m');
    expect(formatTimeUntil('2026-12-17T09:00:00Z', now)).toBe('3h overdue');
  });

  it('counts calendar days between local dates', () => {
    expect(calendarDaysBetween(new Date(2026, 0, 1), new Date(2026, 0, 3))).toBe(2);
    expect(calendarDaysBetween(new Date(2026, 0, 3), new Date(2026, 0, 1))).toBe(-2);
  });

  it('resolves DST gaps and overlaps using the local timezone', async () => {
    // Run in a subprocess so TZ is set before Node initializes its date handling.
    const { execFileSync } = await import('node:child_process');
    const { pathToFileURL } = await import('node:url');
    const { fileURLToPath } = await import('node:url');
    const moduleUrl = pathToFileURL(fileURLToPath(new URL('../../src/utils/date.js', import.meta.url))).href;
    const script = `
      import { fromDateTimeLocalValue, toDateTimeLocalValue } from ${JSON.stringify(moduleUrl)};
      console.log(JSON.stringify({
        gap: fromDateTimeLocalValue('2026-03-08T02:30'),
        overlap: fromDateTimeLocalValue('2026-11-01T01:30'),
        renderedGap: toDateTimeLocalValue('2026-03-08T07:30:00.000Z'),
      }));
    `;
    const output = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
      env: { ...process.env, TZ: 'America/New_York' },
    }).toString();
    const result = JSON.parse(output);
    // 02:30 does not exist on spring-forward day, so it is rejected rather than silently shifted.
    expect(result.gap).toBeNull();
    // 01:30 is ambiguous on fall-back day; the platform picks the first (EDT) occurrence.
    expect(result.overlap).toBe('2026-11-01T05:30:00.000Z');
    // 07:30Z is 03:30 EDT after the spring-forward transition.
    expect(result.renderedGap).toBe('2026-03-08T03:30');
  });
});
