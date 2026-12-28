/**
 * Reminder synchronization between the local queue and the Apps Script
 * cloud service. Operations are coalesced per cloud reminder id, processed
 * strictly in order, and retried with exponential backoff on transient
 * failures. Permanent failures are surfaced in Settings instead of being
 * silently dropped.
 */
import { getAll, getAllByIndex, put, del } from '../database/db.js';
import { getSettings, patchSetting } from '../database/settings.js';
import { backoffMs, isDue, mergeQueuedOp } from '../domain/syncQueue.js';
import {
  cloud,
  CloudAuthError,
  CloudConfigError,
  CloudError,
  CloudNetworkError,
  isCloudConfigured,
  normalizeEndpoint,
} from './cloud.js';
import { emit } from './events.js';
import { newId } from '../utils/id.js';
import { sanitizeError, setRedactedSecret } from '../utils/logger.js';

let activeProcess = null;

function nowIso(now) {
  return new Date(now ?? Date.now()).toISOString();
}

export function isOnline() {
  return !(typeof navigator !== 'undefined' && navigator?.onLine === false);
}

/* ------------------------------------------------------------------ */
/* Queue                                                               */
/* ------------------------------------------------------------------ */

export async function enqueueOp({ cloudId, taskRef, op, payload }) {
  if (!cloudId) throw new Error('A queue operation needs a cloud reminder id.');
  const existing =
    (await getAllByIndex('syncQueue', 'by_cloudId', cloudId)).sort((a, b) =>
      String(a.createdAt).localeCompare(String(b.createdAt)),
    )[0] ?? null;
  const at = new Date().toISOString();
  const incoming = {
    id: existing?.id ?? newId(),
    cloudId,
    taskRef,
    op,
    payload,
    createdAt: existing?.createdAt ?? at,
    updatedAt: at,
    attempts: existing?.attempts ?? 0,
    nextAttemptAt: existing?.nextAttemptAt ?? null,
    lastError: null,
    status: 'queued',
  };
  const merged = mergeQueuedOp(existing, incoming);
  await put('syncQueue', merged);
  emit('sync-queue-changed');
  return merged;
}

/** Single coalesced "cancel everything for this task" operation. */
export async function enqueueCancelTask(taskRef) {
  const cloudId = `task:${taskRef}`;
  const existing = (await getAllByIndex('syncQueue', 'by_cloudId', cloudId))[0] ?? null;
  const at = new Date().toISOString();
  const entry = {
    id: existing?.id ?? newId(),
    cloudId,
    taskRef,
    op: 'cancelTask',
    payload: { action: 'cancelTask', taskRef },
    createdAt: existing?.createdAt ?? at,
    updatedAt: at,
    attempts: existing?.attempts ?? 0,
    nextAttemptAt: null,
    lastError: null,
    status: 'queued',
  };
  await put('syncQueue', entry);
  emit('sync-queue-changed');
  return entry;
}

export async function removeQueuedOpsForTask(taskRef) {
  const entries = await getAllByIndex('syncQueue', 'by_taskRef', taskRef);
  for (const entry of entries) await del('syncQueue', entry.id);
  if (entries.length) emit('sync-queue-changed');
  return entries.length;
}

export async function getQueue() {
  const entries = await getAll('syncQueue');
  return entries.sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
}

export async function getQueueCounts() {
  const entries = await getQueue();
  return {
    total: entries.length,
    failed: entries.filter((entry) => entry.status === 'failed').length,
    pending: entries.filter((entry) => entry.status !== 'failed').length,
  };
}

export async function retryQueueEntry(id) {
  const entries = await getQueue();
  const entry = entries.find((item) => item.id === id);
  if (!entry) return null;
  const next = { ...entry, status: 'queued', attempts: 0, nextAttemptAt: null, lastError: null };
  await put('syncQueue', next);
  emit('sync-queue-changed');
  return next;
}

export async function discardQueueEntry(id) {
  await del('syncQueue', id);
  emit('sync-queue-changed');
}

export async function clearQueue() {
  for (const entry of await getQueue()) await del('syncQueue', entry.id);
  emit('sync-queue-changed');
}

/* ------------------------------------------------------------------ */
/* Cloud config & status                                               */
/* ------------------------------------------------------------------ */

export async function saveCloudConfig({ endpoint, secret }) {
  const normalized = normalizeEndpoint(endpoint);
  const cleanSecret = String(secret ?? '').trim();
  if (cleanSecret.length < 16) throw new CloudConfigError('The shared secret must be at least 16 characters (32+ recommended).');
  setRedactedSecret(cleanSecret);
  const next = await patchSetting('cloud', {
    endpoint: normalized,
    secret: cleanSecret,
    lastStatus: 'unverified',
    lastError: null,
    lastCheckAt: null,
  });
  emit('sync-status');
  return next;
}

export async function clearCloudConfig() {
  setRedactedSecret('');
  const next = await patchSetting('cloud', {
    endpoint: '',
    secret: '',
    lastStatus: 'not_configured',
    lastError: null,
    lastCheckAt: null,
    lastSyncAt: null,
  });
  emit('sync-status');
  return next;
}

function statusForError(error) {
  if (error instanceof CloudAuthError) return 'authorization_required';
  if (error instanceof CloudNetworkError) return 'unavailable';
  if (error instanceof CloudConfigError) return 'not_configured';
  return 'sync_failed';
}

async function recordCloudState(status, error, now = new Date()) {
  await patchSetting('cloud', {
    lastStatus: status,
    lastError: error ? sanitizeError(error) : null,
    lastCheckAt: nowIso(now),
  });
}

export async function checkConnection({ fetchImpl } = {}) {
  const settings = await getSettings();
  if (!isCloudConfigured(settings.cloud)) {
    await patchSetting('cloud', { lastStatus: 'not_configured', lastError: null });
    return { ok: false, status: 'not_configured', error: 'Add the reminder service URL and shared secret first.' };
  }
  try {
    const data = await cloud.health(settings.cloud, { fetchImpl });
    await patchSetting('cloud', { lastStatus: 'connected', lastError: null, lastCheckAt: nowIso() });
    emit('sync-status');
    return { ok: true, data };
  } catch (error) {
    const status = statusForError(error);
    await recordCloudState(status, error);
    emit('sync-status');
    return { ok: false, status, error: sanitizeError(error) };
  }
}

export async function sendTestEmail({ fetchImpl } = {}) {
  const settings = await getSettings();
  if (!isCloudConfigured(settings.cloud)) {
    return { ok: false, status: 'not_configured', error: 'Configure the reminder service first.' };
  }
  try {
    const data = await cloud.testEmail(settings.cloud, { fetchImpl });
    await patchSetting('cloud', { lastStatus: 'connected', lastError: null, lastCheckAt: nowIso() });
    emit('sync-status');
    return { ok: true, data };
  } catch (error) {
    const status = statusForError(error);
    await recordCloudState(status, error);
    emit('sync-status');
    return { ok: false, status, error: sanitizeError(error) };
  }
}

/** Read delivery counts from the Apps Script sheet without exposing task data. */
export async function fetchCloudStatus({ fetchImpl } = {}) {
  const settings = await getSettings();
  if (!isCloudConfigured(settings.cloud)) {
    return { ok: false, status: 'not_configured', error: 'Configure the reminder service first.' };
  }
  setRedactedSecret(settings.cloud.secret);
  try {
    const data = await cloud.status(settings.cloud, {}, { fetchImpl });
    return { ok: true, data };
  } catch (error) {
    const status = statusForError(error);
    await recordCloudState(status, error);
    emit('sync-status');
    return { ok: false, status, error: sanitizeError(error) };
  }
}

export async function getSyncStatus() {
  const [settings, entries] = await Promise.all([getSettings(), getQueue()]);
  setRedactedSecret(settings.cloud?.secret);
  return {
    configured: isCloudConfigured(settings.cloud),
    cloud: settings.cloud,
    queue: {
      total: entries.length,
      failed: entries.filter((entry) => entry.status === 'failed').length,
      pending: entries.filter((entry) => entry.status !== 'failed').length,
      entries,
    },
    online: isOnline(),
  };
}

/* ------------------------------------------------------------------ */
/* Processing                                                          */
/* ------------------------------------------------------------------ */

function mapServerStatus(status) {
  const map = {
    PENDING: 'scheduled',
    SENDING: 'scheduled',
    RETRY: 'failed',
    SENT: 'sent',
    FAILED: 'failed',
    CANCELLED: 'cancelled',
    EXPIRED: 'expired',
    UNKNOWN: 'unknown',
    RETRY_EXHAUSTED: 'failed',
  };
  return map[String(status ?? '').toUpperCase()] ?? null;
}

async function markSynced(entry, data, now) {
  const at = nowIso(now);
  if (entry.op === 'cancelTask') {
    const reminders = await getAllByIndex('reminders', 'by_taskRef', entry.taskRef);
    for (const reminder of reminders) {
      await put('reminders', { ...reminder, syncState: 'synced', lastSyncedAt: at, updatedAt: at });
    }
    return;
  }
  const [reminder] = await getAllByIndex('reminders', 'by_cloudId', entry.cloudId);
  if (!reminder) return;
  const next = { ...reminder, syncState: 'synced', lastSyncedAt: at, updatedAt: at };
  if (entry.op === 'cancel') next.status = 'cancelled';
  else {
    const serverStatus = mapServerStatus(data?.status);
    if (serverStatus) next.status = serverStatus;
    else if (reminder.status === 'pending') next.status = 'scheduled';
  }
  await put('reminders', next);
}

function runOp(entry, config, options) {
  switch (entry.op) {
    case 'register':
      return cloud.register(
        config,
        { reminderId: entry.payload.reminderId, taskRef: entry.payload.taskRef, fireAtUtc: entry.payload.fireAtUtc },
        options,
      );
    case 'update':
      return cloud.update(config, { reminderId: entry.payload.reminderId, fireAtUtc: entry.payload.fireAtUtc }, options);
    case 'cancel':
      return cloud.cancel(config, { reminderId: entry.payload.reminderId }, options);
    case 'cancelTask':
      return cloud.cancelTask(config, { taskRef: entry.taskRef }, options);
    default:
      throw new CloudError(`Unknown queued operation "${entry.op}".`, { code: 'validation' });
  }
}

/**
 * Process queued operations in order.
 * @returns {Promise<{processed: number, skipped?: string, stopped?: string, error?: string}>}
 */
export function processQueue(options = {}) {
  if (activeProcess) return activeProcess;
  activeProcess = runProcessQueue(options).finally(() => {
    activeProcess = null;
  });
  return activeProcess;
}

async function runProcessQueue({ fetchImpl, now = new Date(), maxOps = 50 } = {}) {
  if (!isOnline()) return { processed: 0, skipped: 'offline' };
  const settings = await getSettings();
  const config = settings.cloud;
  setRedactedSecret(config?.secret);
  if (!isCloudConfigured(config)) return { processed: 0, skipped: 'not_configured' };

  const entries = await getQueue();
  let processed = 0;
  let failed = 0;

  for (const entry of entries) {
    if (processed + failed >= maxOps) break;
    if (entry.status === 'failed') continue;
    if (!isDue(entry, now)) break; // strict FIFO: a backing-off entry blocks later ones
    try {
      const data = await runOp(entry, config, { fetchImpl, now });
      await del('syncQueue', entry.id);
      await markSynced(entry, data, now);
      processed += 1;
    } catch (error) {
      if (error instanceof CloudAuthError || error instanceof CloudNetworkError) {
        await recordCloudState(statusForError(error), error, now);
        emit('sync-status');
        return { processed, stopped: statusForError(error), error: sanitizeError(error) };
      }
      if (error instanceof CloudError && error.retryable) {
        const attempts = (entry.attempts ?? 0) + 1;
        const retryAt = new Date(now.getTime() + backoffMs(attempts)).toISOString();
        await put('syncQueue', {
          ...entry,
          attempts,
          nextAttemptAt: retryAt,
          lastError: sanitizeError(error),
          status: 'queued',
        });
        await recordCloudState('sync_failed', error, now);
        emit('sync-status');
        return { processed, stopped: 'retry', retryAt, error: sanitizeError(error) };
      }
      await put('syncQueue', {
        ...entry,
        status: 'failed',
        attempts: (entry.attempts ?? 0) + 1,
        lastError: sanitizeError(error),
      });
      await recordCloudState('sync_failed', error, now);
      failed += 1;
    }
  }

  if (processed > 0) {
    await patchSetting('cloud', { lastStatus: 'connected', lastError: null, lastSyncAt: nowIso(now) });
  }
  emit('sync-status');
  emit('sync-queue-changed');
  return { processed, failed };
}
