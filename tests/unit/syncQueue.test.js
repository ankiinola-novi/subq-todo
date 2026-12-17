import { describe, it, expect } from 'vitest';
import { backoffMs, isDue, mergeQueuedOp } from '../../src/domain/syncQueue.js';

const entry = (overrides = {}) => ({
  id: 'q1',
  cloudId: 'c1',
  taskRef: 't1',
  op: 'register',
  payload: { action: 'register', reminderId: 'c1', taskRef: 't1', fireAtUtc: '2026-12-20T17:00:00.000Z' },
  createdAt: '2026-12-17T12:00:00.000Z',
  updatedAt: '2026-12-17T12:00:00.000Z',
  attempts: 0,
  nextAttemptAt: null,
  status: 'queued',
  ...overrides,
});

describe('mergeQueuedOp', () => {
  it('returns the incoming entry when nothing is queued', () => {
    const incoming = entry();
    expect(mergeQueuedOp(null, incoming)).toBe(incoming);
  });

  it('register + update = update', () => {
    const merged = mergeQueuedOp(entry({ op: 'register', id: 'q1' }), entry({ op: 'update', id: 'q2', payload: { action: 'update', reminderId: 'c1', fireAtUtc: '2026-12-21T17:00:00.000Z' } }));
    expect(merged.op).toBe('update');
    expect(merged.id).toBe('q1');
    expect(merged.createdAt).toBe('2026-12-17T12:00:00.000Z');
    expect(merged.payload.fireAtUtc).toBe('2026-12-21T17:00:00.000Z');
  });

  it('register + cancel = cancel', () => {
    const merged = mergeQueuedOp(entry({ op: 'register' }), entry({ op: 'cancel', payload: { action: 'cancel', reminderId: 'c1' } }));
    expect(merged.op).toBe('cancel');
    expect(merged.payload.action).toBe('cancel');
  });

  it('never resurrects a cancelled reminder', () => {
    const merged = mergeQueuedOp(entry({ op: 'cancel', payload: { action: 'cancel', reminderId: 'c1' } }), entry({ op: 'register' }));
    expect(merged.op).toBe('cancel');
  });

  it('does not downgrade update to register', () => {
    const merged = mergeQueuedOp(entry({ op: 'update' }), entry({ op: 'register' }));
    expect(merged.op).toBe('update');
  });
});

describe('backoffMs', () => {
  it('grows exponentially and caps at 30 minutes', () => {
    expect(backoffMs(1)).toBe(30_000);
    expect(backoffMs(2)).toBe(60_000);
    expect(backoffMs(3)).toBe(120_000);
    expect(backoffMs(20)).toBe(30 * 60_000);
    expect(backoffMs(0)).toBe(30_000);
  });
});

describe('isDue', () => {
  const now = new Date('2026-12-17T12:00:00.000Z');
  it('respects status and next attempt time', () => {
    expect(isDue(entry(), now)).toBe(true);
    expect(isDue(entry({ nextAttemptAt: '2026-12-17T12:10:00.000Z' }), now)).toBe(false);
    expect(isDue(entry({ nextAttemptAt: '2026-12-17T11:10:00.000Z' }), now)).toBe(true);
    expect(isDue(entry({ status: 'failed' }), now)).toBe(false);
    expect(isDue(null, now)).toBe(false);
  });
});
