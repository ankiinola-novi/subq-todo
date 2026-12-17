/**
 * Backup & restore: automatic local snapshots, JSON export/import,
 * and optional writes to a user-picked directory (File System Access API).
 *
 * Browsers cannot silently write to arbitrary folders. Automatic backups
 * always land in IndexedDB; a directory is written only when the user has
 * picked it and granted permission (which may need a fresh user gesture).
 */
import { getAll, get, put, del, withTransaction, requestAsPromise, estimateStorage } from './db.js';
import { createBackupPayload, parseBackupText, mergeTasks, validateBackup, BACKUP_VERSION } from '../domain/backup.js';
import { getSettings, setSetting, patchSetting } from './settings.js';
import { newId } from '../utils/id.js';
import { logError, sanitizeError } from '../utils/logger.js';

const BACKUP_DIRECTORY_KEY = 'backupDirectoryHandle';

function nowIso(now) {
  return new Date(now ?? Date.now()).toISOString();
}

function sizeOf(value) {
  return new TextEncoder().encode(JSON.stringify(value)).length;
}

export async function listSnapshots() {
  const snapshots = await getAll('backups');
  return snapshots.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
}

export async function getSnapshot(id) {
  return get('backups', id);
}

export async function pruneSnapshots(retention) {
  const keep = Math.max(1, Math.min(100, Number(retention) || 10));
  const snapshots = await listSnapshots();
  const extra = snapshots.slice(keep);
  for (const snapshot of extra) await del('backups', snapshot.id);
  return extra.length;
}

/**
 * Create a snapshot of the complete local state.
 * The reminder shared secret and cloud endpoint are never included.
 */
export async function createSnapshot({ reason = 'manual', now = new Date(), writeToDirectory = true } = {}) {
  const [tasks, reminders, settings] = await Promise.all([getAll('tasks'), getAll('reminders'), getSettings()]);
  const payload = createBackupPayload({ tasks, reminders, settings, reason, now });
  const record = {
    id: newId(),
    createdAt: nowIso(now),
    reason,
    version: BACKUP_VERSION,
    taskCount: tasks.length,
    reminderCount: reminders.length,
    size: sizeOf(payload),
    data: payload,
  };
  await put('backups', record);
  await pruneSnapshots(settings.backup.retention);
  await patchSetting('backup', { lastBackupAt: record.createdAt });
  let directoryWrite = null;
  if (writeToDirectory) directoryWrite = await writeSnapshotToDirectory(record);
  return { ...record, directoryWrite };
}

/** Run an automatic snapshot when one is due. */
export async function maybeAutoBackup({ now = new Date() } = {}) {
  const settings = await getSettings();
  const backup = settings.backup;
  if (!backup.autoEnabled) return null;
  const last = backup.lastBackupAt ? Date.parse(backup.lastBackupAt) : 0;
  const frequencyMs = Math.max(1, Number(backup.frequencyHours) || 24) * 3600 * 1000;
  if (now.getTime() - last < frequencyMs) return null;
  const [taskCount, reminderCount] = await Promise.all([getAll('tasks'), getAll('reminders')]);
  if (!taskCount.length && !reminderCount.length) return null;
  return createSnapshot({ reason: 'auto', now });
}

export async function deleteSnapshot(id) {
  await del('backups', id);
}

/* ------------------------------------------------------------------ */
/* Optional backup directory (File System Access API)                  */
/* ------------------------------------------------------------------ */

export function supportsBackupDirectory() {
  return typeof globalThis.window !== 'undefined' && typeof globalThis.window.showDirectoryPicker === 'function';
}

export async function getBackupDirectoryHandle() {
  const record = await get('settings', BACKUP_DIRECTORY_KEY);
  return record?.value ?? null;
}

/** Must be called from a user gesture. */
export async function chooseBackupDirectory() {
  if (!supportsBackupDirectory()) {
    throw new Error('This browser does not support choosing a backup folder. Snapshots stay in the app database.');
  }
  const handle = await globalThis.window.showDirectoryPicker({ id: 'subq-todo-backups', mode: 'readwrite', startIn: 'documents' });
  await setSetting(BACKUP_DIRECTORY_KEY, handle);
  const permission = await queryDirectoryPermission(handle);
  await patchSetting('backup', {
    directoryEnabled: true,
    directoryStatus: permission === 'granted' ? 'connected' : 'permission_required',
    lastDirectoryError: null,
  });
  return handle;
}

export async function clearBackupDirectory() {
  await setSetting(BACKUP_DIRECTORY_KEY, null);
  await patchSetting('backup', { directoryEnabled: false, directoryStatus: 'not_selected', lastDirectoryError: null });
}

export async function queryDirectoryPermission(handle) {
  if (!handle?.queryPermission) return 'unknown';
  try {
    return await handle.queryPermission({ mode: 'readwrite' });
  } catch {
    return 'unknown';
  }
}

/** Re-request permission; requires a user gesture. */
export async function requestDirectoryPermission() {
  const handle = await getBackupDirectoryHandle();
  if (!handle) throw new Error('Choose a backup folder first.');
  const permission = handle.requestPermission ? await handle.requestPermission({ mode: 'readwrite' }) : 'unknown';
  await patchSetting('backup', {
    directoryStatus: permission === 'granted' ? 'connected' : 'permission_required',
  });
  return permission;
}

export async function writeSnapshotToDirectory(record) {
  try {
    const handle = await getBackupDirectoryHandle();
    if (!handle) return { written: false, reason: 'no_directory' };
    const permission = await queryDirectoryPermission(handle);
    if (permission !== 'granted') {
      await patchSetting('backup', { directoryStatus: permission === 'denied' ? 'denied' : 'permission_required' });
      return { written: false, reason: permission };
    }
    const stamp = record.createdAt.replace(/[:.]/g, '-');
    const filename = `subq-todo-backup-${stamp}.json`;
    const fileHandle = await handle.getFileHandle(filename, { create: true });
    const writable = await fileHandle.createWritable();
    await writable.write(JSON.stringify(record.data, null, 2));
    await writable.close();
    await patchSetting('backup', { directoryStatus: 'connected', lastDirectoryError: null });
    return { written: true, filename };
  } catch (error) {
    logError('backup.directory', error);
    await patchSetting('backup', { directoryStatus: 'error', lastDirectoryError: sanitizeError(error) }).catch(() => {});
    return { written: false, reason: 'error', error: sanitizeError(error) };
  }
}

/* ------------------------------------------------------------------ */
/* Manual export / import                                              */
/* ------------------------------------------------------------------ */

export async function exportBackupJson({ now = new Date() } = {}) {
  const [tasks, reminders, settings] = await Promise.all([getAll('tasks'), getAll('reminders'), getSettings()]);
  const payload = createBackupPayload({ tasks, reminders, settings, reason: 'manual', now });
  const stamp = nowIso(now).slice(0, 10);
  return { payload, json: JSON.stringify(payload, null, 2), filename: `subq-todo-backup-${stamp}.json` };
}

/** Validate a backup file without touching stored data. */
export function previewImport(text) {
  return parseBackupText(text);
}

function buildRegisterEntry(reminder, now) {
  const at = nowIso(now);
  return {
    id: newId(),
    cloudId: reminder.cloudId,
    taskRef: reminder.taskRef,
    op: 'register',
    payload: {
      action: 'register',
      reminderId: reminder.cloudId,
      taskRef: reminder.taskRef,
      fireAtUtc: reminder.fireAt,
    },
    createdAt: at,
    updatedAt: at,
    attempts: 0,
    nextAttemptAt: null,
    lastError: null,
    status: 'queued',
  };
}

/**
 * Apply a validated backup.
 * @param {string|object} input JSON text or a result from previewImport
 * @param {{mode?: 'replace'|'merge', now?: Date}} options
 */
export async function importBackup(input, { mode = 'replace', now = new Date() } = {}) {
  let result;
  if (typeof input === 'string') result = parseBackupText(input);
  else if (input && typeof input.ok === 'boolean') result = input;
  else result = validateBackup(input);
  if (!result?.ok) {
    const error = new Error(result?.errors?.[0] ?? 'This backup cannot be imported.');
    error.errors = result?.errors ?? [];
    throw error;
  }
  const { tasks: importedTasks, reminders: importedReminders, settings: importedSettings } = result.data;
  const at = nowIso(now);
  let counts;

  if (mode === 'replace') {
    counts = await withTransaction(['tasks', 'reminders', 'syncQueue'], 'readwrite', async (stores) => {
      await requestAsPromise(stores.tasks.clear());
      await requestAsPromise(stores.reminders.clear());
      await requestAsPromise(stores.syncQueue.clear());
      for (const task of importedTasks) await requestAsPromise(stores.tasks.put(task));
      for (const reminder of importedReminders) {
        const record = { ...reminder, syncState: 'queued', updatedAt: at };
        await requestAsPromise(stores.reminders.put(record));
        if (['pending', 'scheduled', 'failed'].includes(record.status)) {
          await requestAsPromise(stores.syncQueue.put(buildRegisterEntry(record, now)));
        }
      }
      return { added: importedTasks.length, updated: 0, skipped: 0, reminders: importedReminders.length };
    });
  } else {
    counts = await withTransaction(['tasks', 'reminders', 'syncQueue'], 'readwrite', async (stores) => {
      const existingTasks = await requestAsPromise(stores.tasks.getAll());
      const merged = mergeTasks(existingTasks, importedTasks);
      for (const task of merged.tasks) await requestAsPromise(stores.tasks.put(task));
      const taskIds = new Set(merged.tasks.map((task) => task.id));
      const existingReminderIds = new Set((await requestAsPromise(stores.reminders.getAll())).map((r) => r.id));
      const queuedCloudIds = new Set((await requestAsPromise(stores.syncQueue.getAll())).map((entry) => entry.cloudId));
      let reminders = 0;
      for (const reminder of importedReminders) {
        if (!taskIds.has(reminder.taskId) || existingReminderIds.has(reminder.id)) continue;
        const record = { ...reminder, syncState: 'queued', updatedAt: at };
        await requestAsPromise(stores.reminders.put(record));
        if (['pending', 'scheduled', 'failed'].includes(record.status) && !queuedCloudIds.has(record.cloudId)) {
          await requestAsPromise(stores.syncQueue.put(buildRegisterEntry(record, now)));
          queuedCloudIds.add(record.cloudId);
        }
        reminders += 1;
      }
      return { added: merged.added, updated: merged.updated, skipped: merged.skipped, reminders };
    });
  }

  if (importedSettings?.theme) await setSetting('theme', importedSettings.theme);
  if (Array.isArray(importedSettings?.categories) && importedSettings.categories.length) {
    const current = await getSettings();
    const categories = [...new Set([...(current.categories ?? []), ...importedSettings.categories])];
    await setSetting('categories', categories);
  }
  return counts;
}

export async function restoreSnapshot(id, { now = new Date() } = {}) {
  const snapshot = await getSnapshot(id);
  if (!snapshot) throw new Error('Backup snapshot not found.');
  return importBackup(
    { ok: true, errors: [], warnings: [], data: snapshot.data, summary: null },
    { mode: 'replace', now },
  );
}

/** Irreversible local data wipe (settings keep the chosen theme unless reset). */
export async function wipeLocalData({ keepTheme = true } = {}) {
  const settings = await getSettings();
  await withTransaction(['tasks', 'reminders', 'syncQueue', 'backups'], 'readwrite', async (stores) => {
    for (const name of ['tasks', 'reminders', 'syncQueue', 'backups']) await requestAsPromise(stores[name].clear());
  });
  await setSetting('categories', []);
  await setSetting('backup', { ...settings.backup, lastBackupAt: null, directoryEnabled: settings.backup.directoryEnabled });
  if (!keepTheme) await setSetting('theme', 'system');
}

export async function getLocalDataInfo() {
  const [tasks, reminders, queue, snapshots] = await Promise.all([
    getAll('tasks'),
    getAll('reminders'),
    getAll('syncQueue'),
    getAll('backups'),
  ]);
  const storage = await estimateStorage();
  return {
    tasks: tasks.length,
    reminders: reminders.length,
    queuedOperations: queue.length,
    snapshots: snapshots.length,
    storage,
    databaseName: (await import('./db.js')).getDatabaseName(),
  };
}
