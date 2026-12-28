/**
 * Local reminder engine.
 *
 * A reminder record mirrors one cloud reminder:
 *   status:     pending | scheduled | sent | failed | cancelled
 *   syncState:  queued | synced | discarded
 *
 * Reconciliation is idempotent: the desired plan is diffed against active
 * reminders, so editing a task only creates/updates/cancels what changed.
 */
import { getAll, getAllByIndex, put } from '../database/db.js';
import { listTasks } from '../database/tasks.js';
import { computeReminderPlan, diffReminderPlan, isActiveReminder } from '../domain/reminderPlan.js';
import { enqueueOp, enqueueCancelTask, removeQueuedOpsForTask, getQueue } from './sync.js';
import { newId } from '../utils/id.js';
import { logError } from '../utils/logger.js';

function nowIso(now) {
  return new Date(now ?? Date.now()).toISOString();
}

export async function getRemindersForTask(taskId) {
  return getAllByIndex('reminders', 'by_taskId', taskId);
}

export async function getAllReminders() {
  return getAll('reminders');
}

export async function getActiveReminders() {
  return (await getAllReminders()).filter(isActiveReminder);
}

/**
 * Bring the stored reminders of one task in line with its current settings.
 * Cancels outstanding reminders when the task is completed.
 */
export async function reconcileTaskReminders(task, { now = new Date() } = {}) {
  if (!task) return { created: 0, updated: 0, cancelled: 0, unchanged: 0 };
  const existing = await getRemindersForTask(task.id);
  const plan = computeReminderPlan(task, { now, includePast: true });
  const diff = diffReminderPlan(existing, plan, { now });
  const at = nowIso(now);
  let created = 0;
  let updated = 0;
  let cancelled = 0;

  for (const entry of diff.create) {
    const cloudId = newId();
    const reminder = {
      id: newId(),
      cloudId,
      taskId: task.id,
      taskRef: task.taskRef,
      kind: entry.kind,
      offsetMinutes: entry.offsetMinutes,
      fireAt: entry.fireAt,
      status: 'pending',
      syncState: 'queued',
      createdAt: at,
      updatedAt: at,
      lastSyncedAt: null,
    };
    await put('reminders', reminder);
    await enqueueOp({
      cloudId,
      taskRef: task.taskRef,
      op: 'register',
      payload: { action: 'register', reminderId: cloudId, taskRef: task.taskRef, fireAtUtc: entry.fireAt },
    });
    created += 1;
  }

  for (const { reminder, fireAt } of diff.update) {
    await put('reminders', { ...reminder, fireAt, syncState: 'queued', updatedAt: at });
    await enqueueOp({
      cloudId: reminder.cloudId,
      taskRef: reminder.taskRef,
      op: 'update',
      payload: { action: 'update', reminderId: reminder.cloudId, fireAtUtc: fireAt },
    });
    updated += 1;
  }

  for (const reminder of diff.cancel) {
    await put('reminders', { ...reminder, status: 'cancelled', syncState: 'queued', cancelledAt: at, updatedAt: at });
    await enqueueOp({
      cloudId: reminder.cloudId,
      taskRef: reminder.taskRef,
      op: 'cancel',
      payload: { action: 'cancel', reminderId: reminder.cloudId },
    });
    cancelled += 1;
  }

  return { created, updated, cancelled, unchanged: diff.unchanged.length };
}

/**
 * Cancel every active reminder of a task (completion, deletion).
 * For deletion we send one cancelTask operation instead of N cancels.
 */
export async function cancelTaskReminders(task, { reason = 'cancelled', useTaskCancel = false, now = new Date() } = {}) {
  if (!task) return 0;
  const reminders = await getRemindersForTask(task.id);
  const active = reminders.filter(isActiveReminder);
  const at = nowIso(now);
  for (const reminder of active) {
    await put('reminders', { ...reminder, status: 'cancelled', syncState: 'queued', cancelledAt: at, updatedAt: at, cancelReason: reason });
  }

  if (useTaskCancel && reminders.length) {
    await removeQueuedOpsForTask(task.taskRef);
    await enqueueCancelTask(task.taskRef);
  } else {
    for (const reminder of active) {
      await enqueueOp({
        cloudId: reminder.cloudId,
        taskRef: reminder.taskRef,
        op: 'cancel',
        payload: { action: 'cancel', reminderId: reminder.cloudId },
      });
    }
  }
  return active.length;
}

/**
 * Heal the queue after an interrupted write or a restored backup:
 * every reminder marked "queued" must have a queue entry.
 */
export async function ensureQueueConsistency() {
  const [reminders, queue] = await Promise.all([getAllReminders(), getQueue()]);
  const queuedCloudIds = new Set(queue.map((entry) => entry.cloudId));
  const taskCancelRefs = new Set(queue.filter((entry) => entry.op === 'cancelTask').map((entry) => entry.taskRef));
  let healed = 0;
  for (const reminder of reminders) {
    if (reminder.syncState !== 'queued') continue;
    if (queuedCloudIds.has(reminder.cloudId) || taskCancelRefs.has(reminder.taskRef)) continue;
    if (reminder.status === 'cancelled') {
      await enqueueOp({
        cloudId: reminder.cloudId,
        taskRef: reminder.taskRef,
        op: 'cancel',
        payload: { action: 'cancel', reminderId: reminder.cloudId },
      });
    } else if (isActiveReminder(reminder)) {
      await enqueueOp({
        cloudId: reminder.cloudId,
        taskRef: reminder.taskRef,
        op: 'register',
        payload: { action: 'register', reminderId: reminder.cloudId, taskRef: reminder.taskRef, fireAtUtc: reminder.fireAt },
      });
    }
    healed += 1;
  }
  return healed;
}

/** Reconcile every task (run at startup, cheap for personal-sized data). */
export async function reconcileAllTasks({ now = new Date() } = {}) {
  const tasks = await listTasks();
  let changed = 0;
  for (const task of tasks) {
    try {
      const result = await reconcileTaskReminders(task, { now });
      changed += result.created + result.updated + result.cancelled;
    } catch (error) {
      logError('reminders.reconcile', error);
    }
  }
  return changed;
}

export async function getReminderStats() {
  const reminders = await getAllReminders();
  const stats = { pending: 0, scheduled: 0, sent: 0, failed: 0, cancelled: 0, expired: 0, unknown: 0, total: reminders.length };
  for (const reminder of reminders) {
    if (stats[reminder.status] !== undefined) stats[reminder.status] += 1;
  }
  stats.nextFireAt = reminders
    .filter((r) => ['pending', 'scheduled'].includes(r.status))
    .map((r) => r.fireAt)
    .sort()[0] ?? null;
  return stats;
}
