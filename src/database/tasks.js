/**
 * Task repository. Tasks are the full-fidelity records that never leave
 * the device (apart from opaque references used by the reminder service).
 */
import { get, getAll, put, del, count, withTransaction, requestAsPromise } from './db.js';
import { newId, newTaskRef } from '../utils/id.js';

const EDITABLE_FIELDS = [
  'title',
  'description',
  'notes',
  'category',
  'priority',
  'deadline',
  'reminderMode',
  'reminderOffsets',
  'customReminderAt',
];

const HISTORY_LIMIT = 200;

function timestamp(now) {
  return new Date(now ?? Date.now()).toISOString();
}

function pushHistory(task, entry) {
  task.history = [...(task.history ?? []), entry].slice(-HISTORY_LIMIT);
}

export async function createTask(input, { now = new Date() } = {}) {
  const at = timestamp(now);
  const task = {
    id: newId(),
    title: input.title,
    description: input.description ?? '',
    notes: input.notes ?? '',
    category: input.category || 'Inbox',
    priority: input.priority || 'medium',
    deadline: input.deadline ?? null,
    completed: false,
    completedAt: null,
    archived: false,
    archivedAt: null,
    createdAt: at,
    updatedAt: at,
    reminderMode: input.reminderMode ?? 'none',
    reminderOffsets: input.reminderOffsets ?? [],
    customReminderAt: input.customReminderAt ?? null,
    taskRef: newTaskRef(),
    history: [{ at, type: 'created' }],
  };
  await put('tasks', task);
  return task;
}

export async function updateTask(id, changes, { now = new Date() } = {}) {
  return withTransaction(['tasks'], 'readwrite', async (stores) => {
    const task = await requestAsPromise(stores.tasks.get(id));
    if (!task) throw new Error('Task not found.');
    const changed = [];
    for (const field of EDITABLE_FIELDS) {
      if (!(field in changes)) continue;
      if (JSON.stringify(changes[field]) === JSON.stringify(task[field])) continue;
      task[field] = changes[field];
      changed.push(field);
    }
    if (!changed.length) return task;
    task.updatedAt = timestamp(now);
    pushHistory(task, { at: task.updatedAt, type: 'updated', fields: changed });
    await requestAsPromise(stores.tasks.put(task));
    return task;
  });
}

export async function setTaskCompleted(id, completed, { now = new Date() } = {}) {
  return withTransaction(['tasks'], 'readwrite', async (stores) => {
    const task = await requestAsPromise(stores.tasks.get(id));
    if (!task) throw new Error('Task not found.');
    if (task.completed === Boolean(completed)) return task;
    const at = timestamp(now);
    task.completed = Boolean(completed);
    task.completedAt = task.completed ? at : null;
    task.updatedAt = at;
    pushHistory(task, { at, type: task.completed ? 'completed' : 'reopened' });
    await requestAsPromise(stores.tasks.put(task));
    return task;
  });
}

export async function setTaskArchived(id, archived, { now = new Date() } = {}) {
  return withTransaction(['tasks'], 'readwrite', async (stores) => {
    const task = await requestAsPromise(stores.tasks.get(id));
    if (!task) throw new Error('Task not found.');
    if (task.archived === Boolean(archived)) return task;
    const at = timestamp(now);
    task.archived = Boolean(archived);
    task.archivedAt = task.archived ? at : null;
    task.updatedAt = at;
    pushHistory(task, { at, type: task.archived ? 'archived' : 'unarchived' });
    await requestAsPromise(stores.tasks.put(task));
    return task;
  });
}

export async function deleteTaskRecord(id) {
  await del('tasks', id);
}

export async function getTask(id) {
  return get('tasks', id);
}

export async function listTasks() {
  const tasks = await getAll('tasks');
  return tasks.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
}

export async function countTasks() {
  return count('tasks');
}

/** Remove every task (and their reminders are handled by the caller). */
export async function clearTasks() {
  return withTransaction(['tasks'], 'readwrite', (stores) => requestAsPromise(stores.tasks.clear()));
}
