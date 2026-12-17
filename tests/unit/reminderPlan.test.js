import { describe, it, expect } from 'vitest';
import {
  computeReminderPlan,
  diffReminderPlan,
  normalizeOffsets,
  reminderKey,
} from '../../src/domain/reminderPlan.js';

const NOW = new Date('2026-12-17T12:00:00.000Z');

function task(overrides = {}) {
  return {
    id: 'task-1',
    deadline: '2026-12-20T17:00:00.000Z',
    completed: false,
    reminderMode: 'offsets',
    reminderOffsets: [1440, 180, 30],
    customReminderAt: null,
    ...overrides,
  };
}

function reminder(overrides = {}) {
  return {
    id: 'r1',
    cloudId: 'c1',
    kind: 'offset',
    offsetMinutes: 30,
    fireAt: '2026-12-20T16:30:00.000Z',
    status: 'pending',
    ...overrides,
  };
}

describe('normalizeOffsets', () => {
  it('dedupes, sorts descending and drops invalid values', () => {
    expect(normalizeOffsets([30, 1440, 30, -5, 0, '60', null, NaN, 9999999])).toEqual([1440, 60, 30]);
    expect(normalizeOffsets(null)).toEqual([]);
  });
});

describe('computeReminderPlan', () => {
  it('builds one reminder per offset in the future', () => {
    const plan = computeReminderPlan(task(), { now: NOW });
    expect(plan.map((entry) => entry.offsetMinutes)).toEqual([1440, 180, 30]);
    expect(plan[2].fireAt).toBe('2026-12-20T16:30:00.000Z');
    expect(plan.every((entry) => entry.kind === 'offset')).toBe(true);
  });

  it('can include past entries for reconciliation', () => {
    const late = task({ deadline: '2026-12-17T12:10:00.000Z' });
    expect(computeReminderPlan(late, { now: NOW })).toHaveLength(0);
    expect(computeReminderPlan(late, { now: NOW, includePast: true })).toHaveLength(3);
  });

  it('returns nothing for completed tasks', () => {
    expect(computeReminderPlan(task({ completed: true }), { now: NOW })).toEqual([]);
  });

  it('supports a single custom reminder', () => {
    const plan = computeReminderPlan(
      task({ reminderMode: 'custom', customReminderAt: '2026-12-19T09:00:00.000Z' }),
      { now: NOW },
    );
    expect(plan).toEqual([
      { key: 'custom:2026-12-19T09:00:00.000Z', kind: 'custom', offsetMinutes: null, fireAt: '2026-12-19T09:00:00.000Z' },
    ]);
  });

  it('ignores invalid timestamps', () => {
    expect(computeReminderPlan(task({ deadline: 'bogus' }), { now: NOW })).toEqual([]);
    expect(computeReminderPlan(task({ reminderMode: 'custom', customReminderAt: 'bogus' }), { now: NOW })).toEqual([]);
  });
});

describe('reminderKey', () => {
  it('is stable for offsets and time-based for custom reminders', () => {
    expect(reminderKey(reminder())).toBe('offset:30');
    expect(reminderKey(reminder({ kind: 'custom', offsetMinutes: null, fireAt: '2026-12-19T09:00:00.000Z' }))).toBe(
      'custom:2026-12-19T09:00:00.000Z',
    );
  });
});

describe('diffReminderPlan', () => {
  it('creates missing reminders only in the future', () => {
    const plan = computeReminderPlan(task(), { now: NOW, includePast: true });
    const diff = diffReminderPlan([], plan, { now: NOW });
    expect(diff.create).toHaveLength(3);
    expect(diff.update).toHaveLength(0);
    expect(diff.cancel).toHaveLength(0);
  });

  it('keeps matching reminders unchanged', () => {
    const existing = [reminder()];
    const plan = computeReminderPlan(task(), { now: NOW, includePast: true });
    const diff = diffReminderPlan(existing, plan, { now: NOW });
    expect(diff.unchanged.map((r) => r.id)).toEqual(['r1']);
    expect(diff.create).toHaveLength(2);
  });

  it('updates the fire time when the deadline moves', () => {
    const existing = [reminder()];
    const moved = task({ deadline: '2026-12-21T17:00:00.000Z' });
    const plan = computeReminderPlan(moved, { now: NOW, includePast: true });
    const diff = diffReminderPlan(existing, plan, { now: NOW });
    expect(diff.update).toHaveLength(1);
    expect(diff.update[0].fireAt).toBe('2026-12-21T16:30:00.000Z');
    expect(diff.cancel).toHaveLength(0);
  });

  it('cancels stale reminders when the mode changes', () => {
    const existing = [reminder()];
    const plan = computeReminderPlan(task({ reminderMode: 'none' }), { now: NOW, includePast: true });
    const diff = diffReminderPlan(existing, plan, { now: NOW });
    expect(diff.cancel.map((r) => r.id)).toEqual(['r1']);
    expect(diff.create).toHaveLength(0);
  });

  it('keeps an overdue outstanding reminder that still matches the plan', () => {
    const overdue = reminder({ fireAt: '2026-12-17T11:00:00.000Z' });
    const plan = [{ key: 'offset:30', kind: 'offset', offsetMinutes: 30, fireAt: '2026-12-17T11:00:00.000Z' }];
    const diff = diffReminderPlan([overdue], plan, { now: NOW });
    expect(diff.cancel).toHaveLength(0);
    expect(diff.unchanged).toHaveLength(1);
  });

  it('cancels duplicate active reminders for the same key', () => {
    const first = reminder({ id: 'r1' });
    const second = reminder({ id: 'r2' });
    const plan = computeReminderPlan(task(), { now: NOW, includePast: true });
    const diff = diffReminderPlan([first, second], plan, { now: NOW });
    expect(diff.cancel.map((r) => r.id)).toEqual(['r2']);
  });

  it('ignores sent and cancelled reminders', () => {
    const sent = reminder({ id: 'sent', status: 'sent' });
    const cancelled = reminder({ id: 'cancelled', status: 'cancelled' });
    const plan = computeReminderPlan(task(), { now: NOW, includePast: true });
    const diff = diffReminderPlan([sent, cancelled], plan, { now: NOW });
    expect(diff.create).toHaveLength(3);
    expect(diff.cancel).toHaveLength(0);
    expect(diff.unchanged).toHaveLength(0);
  });
});
