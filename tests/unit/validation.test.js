import { describe, it, expect } from 'vitest';
import { validateTaskInput } from '../../src/domain/validation.js';

const NOW = new Date('2026-12-17T12:00:00.000Z');

describe('validateTaskInput', () => {
  it('accepts a minimal task and normalizes it', () => {
    const result = validateTaskInput({ title: '  Buy milk  ' }, { now: NOW });
    expect(result.ok).toBe(true);
    expect(result.value).toMatchObject({
      title: 'Buy milk',
      category: 'Inbox',
      priority: 'medium',
      reminderMode: 'none',
      deadline: null,
      reminderOffsets: [],
      customReminderAt: null,
    });
  });

  it('requires a title and limits its length', () => {
    expect(validateTaskInput({ title: '   ' }, { now: NOW }).errors.title).toMatch(/title/i);
    expect(validateTaskInput({ title: 'x'.repeat(201) }, { now: NOW }).errors.title).toMatch(/200/);
  });

  it('validates priority and reminder mode', () => {
    const result = validateTaskInput({ title: 'T', priority: 'urgent', reminderMode: 'telepathy' }, { now: NOW });
    expect(result.errors.priority).toBeTruthy();
    expect(result.errors.reminderMode).toBeTruthy();
  });

  it('requires a deadline for offset reminders', () => {
    const result = validateTaskInput({ title: 'T', reminderMode: 'offsets', reminderOffsets: [30] }, { now: NOW });
    expect(result.ok).toBe(false);
    expect(result.errors.deadline).toMatch(/deadline/i);
  });

  it('requires at least one offset', () => {
    const result = validateTaskInput(
      { title: 'T', reminderMode: 'offsets', reminderOffsets: [], deadline: '2026-12-20T17:00:00.000Z' },
      { now: NOW },
    );
    expect(result.errors.reminderOffsets).toBeTruthy();
  });

  it('warns when every offset is in the past', () => {
    const result = validateTaskInput(
      { title: 'T', reminderMode: 'offsets', reminderOffsets: [30], deadline: '2026-12-17T12:10:00.000Z' },
      { now: NOW },
    );
    expect(result.ok).toBe(true);
    expect(result.warnings[0]).toMatch(/past/i);
  });

  it('requires a valid custom reminder time', () => {
    expect(validateTaskInput({ title: 'T', reminderMode: 'custom' }, { now: NOW }).errors.customReminderAt).toBeTruthy();
    expect(
      validateTaskInput({ title: 'T', reminderMode: 'custom', customReminderAt: 'not-a-date' }, { now: NOW }).errors.customReminderAt,
    ).toBeTruthy();
    const past = validateTaskInput(
      { title: 'T', reminderMode: 'custom', customReminderAt: '2026-12-17T11:00:00.000Z' },
      { now: NOW },
    );
    expect(past.ok).toBe(true);
    expect(past.warnings[0]).toMatch(/past/i);
  });

  it('rejects an invalid deadline', () => {
    const result = validateTaskInput({ title: 'T', deadline: '2026-99-99' }, { now: NOW });
    expect(result.errors.deadline).toBeTruthy();
  });

  it('normalizes reminder offsets', () => {
    const result = validateTaskInput(
      { title: 'T', reminderMode: 'offsets', reminderOffsets: [30, 30, 60, -1], deadline: '2026-12-20T17:00:00.000Z' },
      { now: NOW },
    );
    expect(result.value.reminderOffsets).toEqual([60, 30]);
  });
});
