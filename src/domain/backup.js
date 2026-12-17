/**
 * Backup format, validation and merge logic (pure).
 */
import { newId, newTaskRef } from '../utils/id.js';

export const BACKUP_FORMAT = 'subq-todo-backup';
export const BACKUP_VERSION = 1;
export const APP_VERSION = '1.0.0';

const PRIORITIES = ['low', 'medium', 'high'];
const REMINDER_MODES = ['none', 'offsets', 'custom'];
const REMINDER_STATUSES = ['pending', 'scheduled', 'sent', 'failed', 'cancelled'];

function isIsoDate(value) {
  return typeof value === 'string' && Number.isFinite(Date.parse(value));
}

function str(value, fallback = '') {
  return typeof value === 'string' ? value : fallback;
}

function normalizeTask(raw, index, warnings) {
  if (!raw || typeof raw !== 'object') throw new Error(`Task #${index + 1} is not an object.`);
  if (typeof raw.id !== 'string' || !raw.id) throw new Error(`Task #${index + 1} has no id.`);
  if (typeof raw.title !== 'string' || !raw.title.trim()) throw new Error(`Task #${index + 1} has no title.`);
  for (const field of ['createdAt', 'updatedAt']) {
    if (raw[field] !== undefined && !isIsoDate(raw[field])) warnings.push(`Task "${raw.id}": invalid ${field} was replaced.`);
  }
  const now = new Date().toISOString();
  return {
    id: raw.id,
    title: raw.title.trim().slice(0, 200),
    description: str(raw.description).slice(0, 5000),
    notes: str(raw.notes).slice(0, 5000),
    category: str(raw.category, 'Inbox').trim() || 'Inbox',
    priority: PRIORITIES.includes(raw.priority) ? raw.priority : 'medium',
    deadline: isIsoDate(raw.deadline) ? new Date(raw.deadline).toISOString() : null,
    completed: Boolean(raw.completed),
    completedAt: isIsoDate(raw.completedAt) ? raw.completedAt : null,
    archived: Boolean(raw.archived),
    archivedAt: isIsoDate(raw.archivedAt) ? raw.archivedAt : null,
    createdAt: isIsoDate(raw.createdAt) ? raw.createdAt : now,
    updatedAt: isIsoDate(raw.updatedAt) ? raw.updatedAt : now,
    reminderMode: REMINDER_MODES.includes(raw.reminderMode) ? raw.reminderMode : 'none',
    reminderOffsets: Array.isArray(raw.reminderOffsets) ? raw.reminderOffsets.filter((n) => Number.isFinite(Number(n)) && Number(n) > 0) : [],
    customReminderAt: isIsoDate(raw.customReminderAt) ? new Date(raw.customReminderAt).toISOString() : null,
    taskRef: typeof raw.taskRef === 'string' && /^[A-Za-z0-9_-]{4,80}$/.test(raw.taskRef) ? raw.taskRef : newTaskRef(),
    history: Array.isArray(raw.history) ? raw.history.filter((entry) => entry && isIsoDate(entry.at)).slice(-200) : [],
  };
}

function normalizeReminder(raw, index, taskIds, warnings) {
  if (!raw || typeof raw !== 'object') throw new Error(`Reminder #${index + 1} is not an object.`);
  if (typeof raw.id !== 'string' || !raw.id) throw new Error(`Reminder #${index + 1} has no id.`);
  if (!taskIds.has(raw.taskId)) {
    warnings.push(`Reminder ${raw.id} refers to a missing task and was skipped.`);
    return null;
  }
  if (!isIsoDate(raw.fireAt)) {
    warnings.push(`Reminder ${raw.id} has an invalid fire time and was skipped.`);
    return null;
  }
  return {
    id: raw.id,
    cloudId: typeof raw.cloudId === 'string' && raw.cloudId ? raw.cloudId : newId(),
    taskId: raw.taskId,
    taskRef: typeof raw.taskRef === 'string' ? raw.taskRef : '',
    kind: raw.kind === 'custom' ? 'custom' : 'offset',
    offsetMinutes: Number.isFinite(Number(raw.offsetMinutes)) ? Number(raw.offsetMinutes) : null,
    fireAt: new Date(raw.fireAt).toISOString(),
    status: REMINDER_STATUSES.includes(raw.status) ? raw.status : 'pending',
    syncState: 'queued',
    createdAt: isIsoDate(raw.createdAt) ? raw.createdAt : new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
}

function pickSettings(settings) {
  if (!settings || typeof settings !== 'object') return {};
  const out = {};
  if (['light', 'dark', 'system'].includes(settings.theme)) out.theme = settings.theme;
  if (Array.isArray(settings.categories)) out.categories = settings.categories.filter((c) => typeof c === 'string').slice(0, 100);
  return out;
}

export function createBackupPayload({ tasks = [], reminders = [], settings = {}, reason = 'manual', now = new Date() } = {}) {
  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    app: 'Subq Todo',
    appVersion: APP_VERSION,
    exportedAt: new Date(now).toISOString(),
    reason,
    settings: pickSettings(settings),
    tasks,
    reminders,
  };
}

/**
 * Validate and normalize a parsed backup object.
 * @returns {{ok: boolean, errors: string[], warnings: string[], data: ?object, summary: ?object}}
 */
export function validateBackup(input) {
  const errors = [];
  const warnings = [];
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, errors: ['The file does not contain a JSON object.'], warnings, data: null, summary: null };
  }
  if (input.format !== BACKUP_FORMAT) errors.push('This file is not a Subq Todo backup (missing format marker).');
  if (!Number.isInteger(input.version) || input.version < 1) errors.push('The backup version is missing or invalid.');
  else if (input.version > BACKUP_VERSION) errors.push(`Backup version ${input.version} is newer than this app supports (version ${BACKUP_VERSION}). Update the app before importing.`);
  if (!Array.isArray(input.tasks)) errors.push('The backup does not contain a task list.');
  if (input.reminders !== undefined && !Array.isArray(input.reminders)) errors.push('The reminder list is malformed.');
  if (errors.length) return { ok: false, errors, warnings, data: null, summary: null };

  const tasks = [];
  for (const [index, raw] of input.tasks.entries()) {
    try {
      tasks.push(normalizeTask(raw, index, warnings));
    } catch (error) {
      errors.push(error.message);
    }
  }
  if (!tasks.length && input.tasks.length) errors.push('No valid tasks could be read from the backup.');

  const ids = new Map(tasks.map((task) => [task.id, task]));
  const reminders = [];
  for (const [index, raw] of (input.reminders ?? []).entries()) {
    try {
      const reminder = normalizeReminder(raw, index, ids, warnings);
      if (reminder) {
        if (!reminder.taskRef) reminder.taskRef = ids.get(reminder.taskId)?.taskRef ?? '';
        reminders.push(reminder);
      }
    } catch (error) {
      errors.push(error.message);
    }
  }

  if (errors.length) return { ok: false, errors, warnings, data: null, summary: null };

  const deadlines = tasks.map((t) => t.deadline).filter(Boolean).sort();
  return {
    ok: true,
    errors,
    warnings,
    data: { tasks, reminders, settings: pickSettings(input.settings) },
    summary: {
      exportedAt: isIsoDate(input.exportedAt) ? input.exportedAt : null,
      tasks: tasks.length,
      reminders: reminders.length,
      completed: tasks.filter((t) => t.completed).length,
      archived: tasks.filter((t) => t.archived).length,
      categories: new Set(tasks.map((t) => t.category)).size,
      earliestDeadline: deadlines[0] ?? null,
      latestDeadline: deadlines.at(-1) ?? null,
    },
  };
}

export function parseBackupText(text) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, errors: ['The file is not valid JSON.'], warnings: [], data: null, summary: null };
  }
  return validateBackup(parsed);
}

/**
 * Merge imported tasks into existing ones. Imported tasks win only when
 * they are newer; existing tasks are never silently discarded.
 */
export function mergeTasks(existing, imported) {
  const map = new Map((existing ?? []).map((task) => [task.id, task]));
  let added = 0;
  let updated = 0;
  let skipped = 0;
  for (const task of imported ?? []) {
    const current = map.get(task.id);
    if (!current) {
      map.set(task.id, task);
      added += 1;
    } else if (String(task.updatedAt) > String(current.updatedAt)) {
      map.set(task.id, task);
      updated += 1;
    } else {
      skipped += 1;
    }
  }
  return { tasks: [...map.values()], added, updated, skipped };
}
