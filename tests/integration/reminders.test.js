import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { freshDatabase, dropDatabase, isoAt } from '../helpers/db.js';
import { createTask, setTaskCompleted, listTasks } from '../../src/database/tasks.js';
import {
  cancelTaskReminders,
  ensureQueueConsistency,
  getReminderStats,
  getRemindersForTask,
  reconcileAllTasks,
  reconcileTaskReminders,
} from '../../src/services/reminders.js';
import { getQueue, clearQueue } from '../../src/services/sync.js';
import { removeTask } from '../../src/services/taskService.js';

const NOW = new Date();

async function makeTask(overrides = {}) {
  return createTask(
    {
      title: 'Plan the trip',
      deadline: isoAt(3 * 1440, NOW.getTime()),
      reminderMode: 'offsets',
      reminderOffsets: [1440, 60],
      ...overrides,
    },
    { now: NOW },
  );
}

beforeEach(async () => {
  await freshDatabase();
});

afterEach(async () => {
  await dropDatabase();
});

describe('reminder reconciliation', () => {
  it('creates one local reminder + queued registration per offset', async () => {
    const task = await makeTask();
    const result = await reconcileTaskReminders(task, { now: NOW });
    expect(result.created).toBe(2);
    const reminders = await getRemindersForTask(task.id);
    expect(reminders).toHaveLength(2);
    expect(reminders.every((reminder) => reminder.status === 'pending')).toBe(true);
    const queue = await getQueue();
    expect(queue).toHaveLength(2);
    expect(queue.every((entry) => entry.op === 'register')).toBe(true);
    expect(queue.every((entry) => entry.payload.taskRef === task.taskRef)).toBe(true);
    // The queue carries only reminder metadata, never the task title.
    expect(JSON.stringify(queue)).not.toContain('Plan the trip');
  });

  it('is idempotent', async () => {
    const task = await makeTask();
    await reconcileTaskReminders(task, { now: NOW });
    const second = await reconcileTaskReminders(task, { now: NOW });
    expect(second).toMatchObject({ created: 0, updated: 0, cancelled: 0, unchanged: 2 });
    expect(await getQueue()).toHaveLength(2);
  });

  it('updates the same reminder when the deadline moves', async () => {
    const task = await makeTask();
    await reconcileTaskReminders(task, { now: NOW });
    const before = await getRemindersForTask(task.id);
    const moved = { ...task, deadline: isoAt(4 * 1440, NOW.getTime()) };
    const result = await reconcileTaskReminders(moved, { now: NOW });
    expect(result.updated).toBe(2);
    expect(result.created).toBe(0);
    const after = await getRemindersForTask(task.id);
    expect(after.map((reminder) => reminder.id).sort()).toEqual(before.map((reminder) => reminder.id).sort());
    const queue = await getQueue();
    expect(queue).toHaveLength(2);
    expect(queue.every((entry) => entry.op === 'update')).toBe(true);
  });

  it('cancels removed offsets and registers new ones', async () => {
    const task = await makeTask();
    await reconcileTaskReminders(task, { now: NOW });
    const changed = { ...task, reminderOffsets: [30] };
    const result = await reconcileTaskReminders(changed, { now: NOW });
    expect(result.cancelled).toBe(2);
    expect(result.created).toBe(1);
    const reminders = await getRemindersForTask(task.id);
    expect(reminders.filter((reminder) => reminder.status === 'cancelled')).toHaveLength(2);
    const queue = await getQueue();
    const ops = queue.map((entry) => entry.op).sort();
    expect(ops).toEqual(['cancel', 'cancel', 'register']);
  });

  it('cancels everything when the task is completed', async () => {
    const task = await makeTask();
    await reconcileTaskReminders(task, { now: NOW });
    const completed = await setTaskCompleted(task.id, true, { now: NOW });
    const result = await reconcileTaskReminders(completed, { now: NOW });
    expect(result.cancelled).toBe(2);
    const reminders = await getRemindersForTask(task.id);
    expect(reminders.every((reminder) => reminder.status === 'cancelled')).toBe(true);
    const queue = await getQueue();
    expect(queue.every((entry) => entry.op === 'cancel')).toBe(true);
  });

  it('cancels all reminders in the cloud when a task is deleted', async () => {
    const task = await makeTask();
    await reconcileTaskReminders(task, { now: NOW });
    await removeTask(task.id, { now: NOW });
    expect(await listTasks()).toHaveLength(0);
    const queue = await getQueue();
    expect(queue).toHaveLength(1);
    expect(queue[0].op).toBe('cancelTask');
    expect(queue[0].taskRef).toBe(task.taskRef);
    const reminders = await getRemindersForTask(task.id);
    expect(reminders.every((reminder) => reminder.status === 'cancelled')).toBe(true);
  });

  it('heals a queue that lost entries', async () => {
    const task = await makeTask();
    await reconcileTaskReminders(task, { now: NOW });
    await clearQueue();
    expect(await getQueue()).toHaveLength(0);
    const healed = await ensureQueueConsistency();
    expect(healed).toBe(2);
    expect(await getQueue()).toHaveLength(2);
  });

  it('reconciles every task at startup, including completed ones', async () => {
    const task = await makeTask();
    await reconcileTaskReminders(task, { now: NOW });
    await setTaskCompleted(task.id, true, { now: NOW }); // bypasses reconciliation on purpose
    const changed = await reconcileAllTasks({ now: NOW });
    expect(changed).toBe(2);
    const stats = await getReminderStats();
    expect(stats.cancelled).toBe(2);
    expect(stats.pending + stats.scheduled).toBe(0);
  });

  it('cancels reminders individually when requested', async () => {
    const task = await makeTask();
    await reconcileTaskReminders(task, { now: NOW });
    const cancelled = await cancelTaskReminders(task, { useTaskCancel: false, now: NOW });
    expect(cancelled).toBe(2);
    const queue = await getQueue();
    expect(queue.every((entry) => entry.op === 'cancel')).toBe(true);
  });

  it('does not schedule reminders for archived tasks? (archiving keeps reminders)', async () => {
    // Archiving is an organizational state, not a cancellation, so reminders stay.
    const task = await makeTask();
    await reconcileTaskReminders(task, { now: NOW });
    const archived = { ...task, archived: true };
    const result = await reconcileTaskReminders(archived, { now: NOW });
    expect(result.cancelled).toBe(0);
  });
});
