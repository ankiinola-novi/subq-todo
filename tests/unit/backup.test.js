import { describe, it, expect } from 'vitest';
import { createBackupPayload, mergeTasks, parseBackupText, validateBackup } from '../../src/domain/backup.js';

const NOW = new Date('2026-12-17T12:00:00.000Z');

function task(overrides = {}) {
  return {
    id: 't1',
    title: 'Private task',
    description: 'Secret details',
    notes: 'More secrets',
    category: 'Work',
    priority: 'high',
    deadline: '2026-12-20T17:00:00.000Z',
    completed: false,
    archived: false,
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-02T10:00:00.000Z',
    reminderMode: 'offsets',
    reminderOffsets: [30],
    customReminderAt: null,
    taskRef: 't_abcdef123456',
    history: [],
    ...overrides,
  };
}

describe('backup payload', () => {
  it('includes tasks but no cloud secrets', () => {
    const payload = createBackupPayload({
      tasks: [task()],
      reminders: [],
      settings: {
        theme: 'dark',
        categories: ['Work'],
        cloud: { endpoint: 'https://secret.example', secret: 'super-secret-value' },
      },
      now: NOW,
    });
    expect(payload.format).toBe('subq-todo-backup');
    expect(payload.version).toBe(1);
    expect(payload.tasks).toHaveLength(1);
    expect(payload.settings).toEqual({ theme: 'dark', categories: ['Work'] });
    expect(JSON.stringify(payload)).not.toContain('super-secret-value');
    expect(JSON.stringify(payload)).not.toContain('secret.example');
  });
});

describe('validateBackup', () => {
  it('accepts a valid backup and summarizes it', () => {
    const payload = createBackupPayload({ tasks: [task(), task({ id: 't2', completed: true })], reminders: [], now: NOW });
    const result = validateBackup(payload);
    expect(result.ok).toBe(true);
    expect(result.summary).toMatchObject({ tasks: 2, completed: 1, archived: 0, categories: 1 });
    expect(result.data.tasks[0].title).toBe('Private task');
  });

  it('rejects non-objects and wrong formats', () => {
    expect(validateBackup(null).ok).toBe(false);
    expect(validateBackup([]).ok).toBe(false);
    expect(validateBackup({ format: 'something-else', version: 1, tasks: [] }).errors[0]).toMatch(/not a Subq Todo backup/);
  });

  it('rejects backups from a newer app version', () => {
    const result = validateBackup({ format: 'subq-todo-backup', version: 99, tasks: [] });
    expect(result.ok).toBe(false);
    expect(result.errors[0]).toMatch(/newer than this app/);
  });

  it('rejects malformed tasks', () => {
    const result = validateBackup({
      format: 'subq-todo-backup',
      version: 1,
      tasks: [{ id: 'x' }, { title: 'no id' }],
    });
    expect(result.ok).toBe(false);
    expect(result.errors[0]).toMatch(/no title/i);
    expect(result.errors[1]).toMatch(/no id/i);
  });

  it('drops orphan reminders with a warning', () => {
    const payload = createBackupPayload({ tasks: [task()], reminders: [], now: NOW });
    payload.reminders = [{ id: 'r1', taskId: 'missing', fireAt: '2026-12-19T10:00:00.000Z' }];
    const result = validateBackup(payload);
    expect(result.ok).toBe(true);
    expect(result.data.reminders).toHaveLength(0);
    expect(result.warnings[0]).toMatch(/missing task/);
  });

  it('normalizes unknown priorities and reminder modes to safe defaults', () => {
    const payload = createBackupPayload({ tasks: [task({ priority: 'ultra', reminderMode: 'psychic' })], now: NOW });
    const result = validateBackup(payload);
    expect(result.data.tasks[0].priority).toBe('medium');
    expect(result.data.tasks[0].reminderMode).toBe('none');
  });

  it('parses JSON text and reports invalid JSON', () => {
    const good = JSON.stringify(createBackupPayload({ tasks: [task()], now: NOW }));
    expect(parseBackupText(good).ok).toBe(true);
    const bad = parseBackupText('{ not json');
    expect(bad.ok).toBe(false);
    expect(bad.errors[0]).toMatch(/valid JSON/);
  });
});

describe('mergeTasks', () => {
  it('adds new tasks and keeps the newest version of existing ones', () => {
    const existing = [task({ id: 't1', title: 'old title', updatedAt: '2026-12-02T10:00:00.000Z' }), task({ id: 't2', title: 'local only' })];
    const imported = [
      task({ id: 't1', title: 'new title', updatedAt: '2026-12-05T10:00:00.000Z' }),
      task({ id: 't3', title: 'brand new' }),
      task({ id: 't2', title: 'older import', updatedAt: '2026-11-01T10:00:00.000Z' }),
    ];
    const result = mergeTasks(existing, imported);
    expect(result.added).toBe(1);
    expect(result.updated).toBe(1);
    expect(result.skipped).toBe(1);
    const byId = Object.fromEntries(result.tasks.map((t) => [t.id, t.title]));
    expect(byId.t1).toBe('new title');
    expect(byId.t2).toBe('local only');
    expect(byId.t3).toBe('brand new');
  });
});
