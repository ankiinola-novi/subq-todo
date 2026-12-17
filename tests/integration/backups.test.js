import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { freshDatabase, dropDatabase, isoAt } from '../helpers/db.js';
import { createTask, listTasks } from '../../src/database/tasks.js';
import { reconcileTaskReminders } from '../../src/services/reminders.js';
import { getQueue, saveCloudConfig } from '../../src/services/sync.js';
import { getSettings, patchSetting, setSetting } from '../../src/database/settings.js';
import {
  chooseBackupDirectory,
  createSnapshot,
  deleteSnapshot,
  exportBackupJson,
  getLocalDataInfo,
  importBackup,
  listSnapshots,
  maybeAutoBackup,
  previewImport,
  restoreSnapshot,
  supportsBackupDirectory,
  wipeLocalData,
} from '../../src/database/backups.js';
import { removeTask } from '../../src/services/taskService.js';

const NOW = new Date('2026-12-17T12:00:00.000Z');

async function seedTask(title = 'Plan the week') {
  const task = await createTask(
    {
      title,
      deadline: isoAt(3 * 1440, NOW.getTime()),
      reminderMode: 'offsets',
      reminderOffsets: [60],
    },
    { now: NOW },
  );
  await reconcileTaskReminders(task, { now: NOW });
  return task;
}

beforeEach(async () => {
  await freshDatabase();
});

afterEach(async () => {
  await dropDatabase();
});

describe('automatic snapshots', () => {
  it('creates a snapshot and updates the last backup time', async () => {
    await seedTask();
    const record = await createSnapshot({ now: NOW });
    expect(record.taskCount).toBe(1);
    expect(record.reminderCount).toBe(1);
    expect(record.size).toBeGreaterThan(0);
    expect(record.data.format).toBe('subq-todo-backup');
    expect(await listSnapshots()).toHaveLength(1);
    expect((await getSettings()).backup.lastBackupAt).toBe(NOW.toISOString());
  });

  it('prunes to the retention count', async () => {
    await seedTask();
    await patchSetting('backup', { retention: 2 });
    for (let i = 0; i < 3; i += 1) {
      await createSnapshot({ now: new Date(NOW.getTime() + i * 60000) });
    }
    const snapshots = await listSnapshots();
    expect(snapshots).toHaveLength(2);
    // Newest kept.
    expect(snapshots[0].createdAt).toBe(new Date(NOW.getTime() + 2 * 60000).toISOString());
  });

  it('only runs when due', async () => {
    await seedTask();
    await patchSetting('backup', { autoEnabled: true, frequencyHours: 24, lastBackupAt: NOW.toISOString() });
    expect(await maybeAutoBackup({ now: new Date(NOW.getTime() + 3600_000) })).toBeNull();
    const created = await maybeAutoBackup({ now: new Date(NOW.getTime() + 25 * 3600_000) });
    expect(created).toBeTruthy();
    expect(created.reason).toBe('auto');
  });

  it('does nothing when disabled or empty', async () => {
    await patchSetting('backup', { autoEnabled: false });
    expect(await maybeAutoBackup({ now: NOW })).toBeNull();
    await patchSetting('backup', { autoEnabled: true, lastBackupAt: null });
    expect(await maybeAutoBackup({ now: NOW })).toBeNull(); // no data yet
  });

  it('deletes a snapshot', async () => {
    await seedTask();
    const record = await createSnapshot({ now: NOW });
    await deleteSnapshot(record.id);
    expect(await listSnapshots()).toHaveLength(0);
  });
});

describe('export', () => {
  it('produces a portable backup without cloud secrets', async () => {
    await saveCloudConfig({ endpoint: 'https://reminders.example/exec', secret: 'super-secret-0123456789abcdef' });
    await seedTask();
    const { json, filename, payload } = await exportBackupJson({ now: NOW });
    expect(filename).toBe('subq-todo-backup-2026-12-17.json');
    expect(payload.tasks).toHaveLength(1);
    expect(json).not.toContain('super-secret-0123456789abcdef');
    expect(json).not.toContain('reminders.example');
    expect(previewImport(json).ok).toBe(true);
  });
});

describe('import', () => {
  it('replaces all data after validation, including restored reminders', async () => {
    const kept = await seedTask('Keep me');
    const { json } = await exportBackupJson({ now: NOW });
    await seedTask('Delete me');
    expect(await listTasks()).toHaveLength(2);

    const counts = await importBackup(json, { mode: 'replace', now: NOW });
    expect(counts.added).toBe(1);
    const tasks = await listTasks();
    expect(tasks.map((task) => task.id)).toEqual([kept.id]);
    const queue = await getQueue();
    expect(queue.length).toBeGreaterThan(0);
    expect(queue.every((entry) => entry.op === 'register')).toBe(true);
  });

  it('merges without overwriting newer local tasks', async () => {
    const original = await seedTask('Original');
    const { json } = await exportBackupJson({ now: NOW });
    const payload = JSON.parse(json);
    payload.tasks.push({ ...payload.tasks[0], id: 'imported-new-task', title: 'Imported task', taskRef: 't_imported_ref', updatedAt: new Date(NOW.getTime() + 999999).toISOString() });

    const counts = await importBackup(payload, { mode: 'merge', now: NOW });
    expect(counts.added).toBe(1);
    expect(counts.skipped).toBe(1);
    const tasks = await listTasks();
    expect(tasks.map((task) => task.title).sort()).toEqual(['Imported task', 'Original']);
    expect(tasks.find((task) => task.id === original.id).title).toBe('Original');
  });

  it('rejects invalid input before touching data', async () => {
    await seedTask('Safe');
    await expect(importBackup('not json', { mode: 'replace' })).rejects.toThrow(/JSON/);
    await expect(importBackup(JSON.stringify({ format: 'other', version: 1, tasks: [] }), { mode: 'replace' })).rejects.toThrow();
    expect(await listTasks()).toHaveLength(1);
  });

  it('restores a snapshot over current data', async () => {
    const task = await seedTask();
    const snapshot = await createSnapshot({ now: NOW });
    await removeTask(task.id, { now: NOW });
    expect(await listTasks()).toHaveLength(0);
    await restoreSnapshot(snapshot.id, { now: NOW });
    expect((await listTasks()).map((item) => item.id)).toEqual([task.id]);
  });
});

describe('local data management', () => {
  it('wipes tasks, queue and snapshots but keeps cloud configuration', async () => {
    await saveCloudConfig({ endpoint: 'https://reminders.example/exec', secret: '0123456789abcdef0123456789abcdef' });
    await seedTask();
    await createSnapshot({ now: NOW });
    await wipeLocalData();
    expect(await listTasks()).toHaveLength(0);
    expect(await listSnapshots()).toHaveLength(0);
    expect(await getQueue()).toHaveLength(0);
    const settings = await getSettings();
    expect(settings.cloud.endpoint).toContain('reminders.example');
    expect(settings.categories).toEqual([]);
  });

  it('reports local database information', async () => {
    await seedTask();
    const info = await getLocalDataInfo();
    expect(info.tasks).toBe(1);
    expect(info.reminders).toBe(1);
    expect(info.databaseName).toMatch(/^subq-test-/);
    expect(info.storage).toHaveProperty('supported');
  });

  it('explains when directory backups are not available', async () => {
    expect(supportsBackupDirectory()).toBe(false);
    await expect(chooseBackupDirectory()).rejects.toThrow(/does not support/);
  });
});
