/**
 * Date & time helpers.
 *
 * Internally every timestamp is stored as an ISO-8601 UTC string.
 * Anything shown to the user is formatted in the browser's local timezone
 * through Intl, so DST transitions are handled by the platform.
 *
 * Local <-> UTC conversion always goes through the Date constructor with
 * local date components, which correctly resolves DST gaps/overlaps.
 */

export const MINUTE_MS = 60 * 1000;
export const HOUR_MS = 60 * MINUTE_MS;
export const DAY_MS = 24 * HOUR_MS;

/** Coerce a value into a valid Date, or return null. */
export function asDate(value) {
  if (value === null || value === undefined || value === '') return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** Coerce a value into an ISO UTC string, or null. */
export function toIso(value) {
  const date = asDate(value);
  return date ? date.toISOString() : null;
}

export function isSameLocalDay(a, b) {
  const da = asDate(a);
  const db = asDate(b);
  if (!da || !db) return false;
  return (
    da.getFullYear() === db.getFullYear() &&
    da.getMonth() === db.getMonth() &&
    da.getDate() === db.getDate()
  );
}

export function startOfLocalDay(value = new Date()) {
  const d = asDate(value) ?? new Date();
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, 0, 0, 0);
}

export function endOfLocalDay(value = new Date()) {
  const d = startOfLocalDay(value);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59, 59, 999);
}

export function addDays(value, days) {
  const d = asDate(value) ?? new Date();
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + days, d.getHours(), d.getMinutes(), d.getSeconds(), d.getMilliseconds());
}

export function addMinutes(value, minutes) {
  const d = asDate(value) ?? new Date();
  return new Date(d.getTime() + minutes * MINUTE_MS);
}

export function isPast(value, now = new Date()) {
  const d = asDate(value);
  return d ? d.getTime() < (asDate(now)?.getTime() ?? Date.now()) : false;
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

/** "2026-12-20T17:00" in local time, for <input type="datetime-local">. */
export function toDateTimeLocalValue(value) {
  const d = asDate(value);
  if (!d) return '';
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/** "2026-12-20" in local time, for <input type="date">. */
export function toDateInputValue(value) {
  const d = asDate(value);
  if (!d) return '';
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/** "17:00" in local time, for <input type="time">. */
export function toTimeInputValue(value) {
  const d = asDate(value);
  if (!d) return '';
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/**
 * Parse a local datetime from an <input type="datetime-local"> value.
 * Returns an ISO UTC string or null for invalid input.
 */
export function fromDateTimeLocalValue(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(String(value ?? '').trim());
  if (!match) return null;
  const [, y, mo, d, h, mi, s] = match.map((part, i) => (i === 0 ? part : Number(part)));
  const date = new Date(y, mo - 1, d, h, mi, s || 0, 0);
  if (Number.isNaN(date.getTime())) return null;
  // Reject values that roll over (e.g. Feb 31) instead of silently shifting.
  if (date.getFullYear() !== y || date.getMonth() !== mo - 1 || date.getDate() !== d || date.getHours() !== h || date.getMinutes() !== mi) {
    return null;
  }
  return date.toISOString();
}

/** Combine a local date input + time input into an ISO UTC string. */
export function combineLocalDateTime(dateValue, timeValue) {
  if (!dateValue) return null;
  if (!timeValue) return fromDateTimeLocalValue(`${dateValue}T00:00`);
  return fromDateTimeLocalValue(`${dateValue}T${timeValue}`);
}

const dateFormatter = (options) => new Intl.DateTimeFormat(undefined, options);

export function formatDate(value, options = { month: 'short', day: 'numeric' }) {
  const d = asDate(value);
  return d ? dateFormatter(options).format(d) : '';
}

export function formatLongDate(value = new Date()) {
  const d = asDate(value);
  return d ? dateFormatter({ weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' }).format(d) : '';
}

export function formatTime(value) {
  const d = asDate(value);
  return d ? dateFormatter({ hour: 'numeric', minute: '2-digit' }).format(d) : '';
}

export function formatDateTime(value) {
  const d = asDate(value);
  return d ? dateFormatter({ month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(d) : '';
}

/** Human duration from minutes: 90 -> "1 hour 30 minutes". */
export function formatDuration(minutes) {
  const total = Math.max(0, Math.round(Number(minutes)));
  if (!Number.isFinite(total)) return '';
  const days = Math.floor(total / 1440);
  const hours = Math.floor((total % 1440) / 60);
  const mins = total % 60;
  const parts = [];
  if (days) parts.push(`${days} day${days === 1 ? '' : 's'}`);
  if (hours) parts.push(`${hours} hour${hours === 1 ? '' : 's'}`);
  if (mins || !parts.length) parts.push(`${mins} minute${mins === 1 ? '' : 's'}`);
  return parts.join(' ');
}

/** Compact duration for chips: 90 -> "1h 30m". */
export function formatDurationShort(minutes) {
  const total = Math.max(0, Math.round(Number(minutes)));
  const days = Math.floor(total / 1440);
  const hours = Math.floor((total % 1440) / 60);
  const mins = total % 60;
  if (days) return `${days}d${hours ? ` ${hours}h` : ''}`;
  if (hours) return `${hours}h${mins ? ` ${mins}m` : ''}`;
  return `${mins}m`;
}

/** "in 3 hours", "2 days ago" ... */
export function formatRelative(value, now = new Date()) {
  const d = asDate(value);
  const n = asDate(now) ?? new Date();
  if (!d) return '';
  const diffMs = d.getTime() - n.getTime();
  const abs = Math.abs(diffMs);
  const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
  if (abs < HOUR_MS) return rtf.format(Math.round(diffMs / MINUTE_MS), 'minute');
  if (abs < DAY_MS) return rtf.format(Math.round(diffMs / HOUR_MS), 'hour');
  if (abs < 30 * DAY_MS) return rtf.format(Math.round(diffMs / DAY_MS), 'day');
  if (abs < 365 * DAY_MS) return rtf.format(Math.round(diffMs / (30 * DAY_MS)), 'month');
  return rtf.format(Math.round(diffMs / (365 * DAY_MS)), 'year');
}

/** "in 2h 15m" / "overdue by 3h" for deadlines. */
export function formatTimeUntil(value, now = new Date()) {
  const d = asDate(value);
  const n = asDate(now) ?? new Date();
  if (!d) return '';
  const diff = d.getTime() - n.getTime();
  const abs = Math.abs(diff);
  const mins = Math.round(abs / MINUTE_MS);
  let unit;
  if (mins < 60) unit = `${mins}m`;
  else if (mins < 1440) unit = `${Math.floor(mins / 60)}h${mins % 60 ? ` ${mins % 60}m` : ''}`;
  else unit = `${Math.floor(mins / 1440)}d${mins % 1440 >= 60 ? ` ${Math.floor((mins % 1440) / 60)}h` : ''}`;
  return diff >= 0 ? `in ${unit}` : `${unit} overdue`;
}

export function greeting(now = new Date()) {
  const hour = (asDate(now) ?? new Date()).getHours();
  if (hour < 5) return 'Good night';
  if (hour < 12) return 'Good morning';
  if (hour < 18) return 'Good afternoon';
  return 'Good evening';
}

/** Number of calendar days from start to end (date parts only). */
export function calendarDaysBetween(start, end) {
  const a = startOfLocalDay(start);
  const b = startOfLocalDay(end);
  return Math.round((b.getTime() - a.getTime()) / DAY_MS);
}
