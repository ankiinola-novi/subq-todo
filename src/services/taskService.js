/**
 * Task orchestration: validation -> database -> reminder reconciliation.
 * The UI only talks to this layer so a task and its reminders stay in step.
 */
import { validateTaskInput } from '../domain/validation.js';
import {
  createTask,
  updateTask,
  setTaskCompleted,
  setTaskArchived,
  deleteTaskRecord,
  getTask,
} from '../database/tasks.js';
import { addCategory } from '../database/settings.js';
import { reconcileTaskReminders, cancelTaskReminders } from './reminders.js';
import { emit } from './events.js';
import { logError, sanitizeError } from '../utils/logger.js';

export class ValidationError extends Error {
  constructor(errors, warnings = []) {
    super(Object.values(errors)[0] ?? 'Please check the form.');
    this.name = 'ValidationError';
    this.errors = errors;
    this.warnings = warnings;
  }
}

async function reconcileSafely(task, { now, prefix = 'Reminders could not be updated' } = {}) {
  try {
    await reconcileTaskReminders(task, { now });
    return null;
  } catch (error) {
    logError('taskService.reconcile', error);
    return `${prefix}: ${sanitizeError(error)}`;
  }
}

/**
 * Create or update a task, then reconcile its reminders.
 * A reminder failure never rolls back the saved task; it is reported.
 * @param {object} input raw form values
 * @param {{taskId?: string|null, now?: Date}} options
 */
export async function saveTask(input, { taskId = null, now = new Date() } = {}) {
  const result = validateTaskInput(input, { now });
  if (!result.ok) throw new ValidationError(result.errors, result.warnings);
  const task = taskId
    ? await updateTask(taskId, result.value, { now })
    : await createTask(result.value, { now });
  if (task.category) await addCategory(task.category);
  const reminderError = await reconcileSafely(task, { now });
  emit('tasks-changed');
  return { task, warnings: [...result.warnings, ...(reminderError ? [reminderError] : [])] };
}

export async function toggleTaskCompleted(id, completed, { now = new Date() } = {}) {
  const task = await setTaskCompleted(id, completed, { now });
  // Completing cancels outstanding reminders; reopening reschedules future ones.
  const reminderError = await reconcileSafely(task, { now });
  emit('tasks-changed');
  return { task, warning: reminderError };
}

export async function toggleTaskArchived(id, archived, { now = new Date() } = {}) {
  const task = await setTaskArchived(id, archived, { now });
  emit('tasks-changed');
  return task;
}

export async function removeTask(id, { now = new Date() } = {}) {
  const task = await getTask(id);
  if (!task) return null;
  try {
    await cancelTaskReminders(task, { reason: 'task deleted', useTaskCancel: true, now });
  } catch (error) {
    logError('taskService.cancelReminders', error);
    // The task is still deleted locally; ensureQueueConsistency heals the queue.
  }
  await deleteTaskRecord(id);
  emit('tasks-changed');
  return task;
}
