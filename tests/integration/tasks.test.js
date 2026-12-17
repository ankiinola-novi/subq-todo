import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { freshDatabase, dropDatabase } from '../helpers/db.js';
import {
  createTask,
  deleteTaskRecord,
  getTask,
  listTasks,
  setTaskArchived,
  setTaskCompleted,
  updateTask,
} from '../../src/database/tasks.js';

const NOW = new Date('2026-12-17T12:00:00.000Z');

beforeEach(async () => {
  await freshDatabase();
});

afterEach(async () => {
  await dropDatabase();
});

describe('task repository', () => {
  it('creates a task with defaults and an opaque cloud reference', async () => {
    const task = await createTask({ title: 'Buy milk' }, { now: NOW });
    expect(task).toMatchObject({
      title: 'Buy milk',
      category: 'Inbox',
      priority: 'medium',
      completed: false,
      archived: false,
      reminderMode: 'none',
    });
    expect(task.id).toMatch(/[0-9a-f-]{36}/);
    expect(task.taskRef).toMatch(/^t_[0-9a-f]{24}$/);
    expect(task.createdAt).toBe(NOW.toISOString());
    expect(task.history[0].type).toBe('created');
    expect(await getTask(task.id)).toEqual(task);
  });

  it('updates editable fields and keeps an audit trail without content', async () => {
    const task = await createTask({ title: 'Original title', description: 'private text' }, { now: NOW });
    const later = new Date(NOW.getTime() + 60000);
    const updated = await updateTask(task.id, { title: 'New title', priority: 'high' }, { now: later });
    expect(updated.title).toBe('New title');
    expect(updated.priority).toBe('high');
    expect(updated.updatedAt).toBe(later.toISOString());
    expect(updated.history.at(-1)).toMatchObject({ type: 'updated' });
    expect(updated.history.at(-1).fields.sort()).toEqual(['priority', 'title']);
    // History records field names only, never the values.
    expect(JSON.stringify(updated.history)).not.toContain('New title');
    expect(JSON.stringify(updated.history)).not.toContain('private text');
  });

  it('does not touch updatedAt when nothing changed', async () => {
    const task = await createTask({ title: 'Same' }, { now: NOW });
    const same = await updateTask(task.id, { title: 'Same' }, { now: new Date(NOW.getTime() + 99999) });
    expect(same.updatedAt).toBe(task.updatedAt);
  });

  it('throws for a missing task', async () => {
    await expect(updateTask('missing', { title: 'x' })).rejects.toThrow(/not found/i);
    await expect(setTaskCompleted('missing', true)).rejects.toThrow(/not found/i);
  });

  it('completes and reopens a task', async () => {
    const task = await createTask({ title: 'Finish' }, { now: NOW });
    const done = await setTaskCompleted(task.id, true, { now: new Date(NOW.getTime() + 1000) });
    expect(done.completed).toBe(true);
    expect(done.completedAt).toBeTruthy();
    expect(done.history.at(-1).type).toBe('completed');
    const reopened = await setTaskCompleted(task.id, false);
    expect(reopened.completed).toBe(false);
    expect(reopened.completedAt).toBeNull();
    expect(reopened.history.at(-1).type).toBe('reopened');
  });

  it('archives and restores a task', async () => {
    const task = await createTask({ title: 'Old' }, { now: NOW });
    const archived = await setTaskArchived(task.id, true);
    expect(archived.archived).toBe(true);
    expect(archived.archivedAt).toBeTruthy();
    const restored = await setTaskArchived(task.id, false);
    expect(restored.archived).toBe(false);
    expect(restored.archivedAt).toBeNull();
  });

  it('lists newest first and deletes records', async () => {
    const first = await createTask({ title: 'First' }, { now: NOW });
    const second = await createTask({ title: 'Second' }, { now: new Date(NOW.getTime() + 1000) });
    const list = await listTasks();
    expect(list.map((task) => task.id)).toEqual([second.id, first.id]);
    await deleteTaskRecord(first.id);
    expect(await getTask(first.id)).toBeUndefined();
    expect(await listTasks()).toHaveLength(1);
  });
});
