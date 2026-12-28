import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHmac } from 'node:crypto';
import { freshDatabase, dropDatabase, isoAt } from '../helpers/db.js';
import { getAllByIndex, put } from '../../src/database/db.js';
import { getSettings } from '../../src/database/settings.js';
import {
  checkConnection,
  discardQueueEntry,
  enqueueOp,
  fetchCloudStatus,
  getQueue,
  getQueueCounts,
  processQueue,
  retryQueueEntry,
  saveCloudConfig,
  sendTestEmail,
} from '../../src/services/sync.js';

const SECRET = 'unit-test-secret-0123456789abcdef';
const NOW = new Date();

function cloudFetch(handler) {
  const calls = [];
  const fn = async (url, options) => {
    const body = JSON.parse(options.body);
    calls.push({ url, options, body });
    return handler(body, calls.length);
  };
  fn.calls = calls;
  return fn;
}

function okResponse(data = { status: 'PENDING' }) {
  return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, data }) };
}

async function seedReminder({ cloudId = 'cloud-1', taskRef = 't_ref_1', status = 'pending' } = {}) {
  const at = NOW.toISOString();
  const reminder = {
    id: `local-${cloudId}`,
    cloudId,
    taskId: 'task-1',
    taskRef,
    kind: 'offset',
    offsetMinutes: 30,
    fireAt: isoAt(60, NOW.getTime()),
    status,
    syncState: 'queued',
    createdAt: at,
    updatedAt: at,
  };
  await put('reminders', reminder);
  return reminder;
}

beforeEach(async () => {
  await freshDatabase();
  await saveCloudConfig({ endpoint: 'https://reminders.example/exec', secret: SECRET });
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await dropDatabase();
});

describe('cloud configuration', () => {
  it('rejects insecure endpoints and short secrets', async () => {
    await expect(saveCloudConfig({ endpoint: 'http://example.com/exec', secret: SECRET })).rejects.toThrow(/https/);
    await expect(saveCloudConfig({ endpoint: 'not a url', secret: SECRET })).rejects.toThrow(/URL/);
    await expect(saveCloudConfig({ endpoint: 'https://example.com/exec', secret: 'short' })).rejects.toThrow(/16/);
    expect((await saveCloudConfig({ endpoint: 'http://localhost:8787/exec', secret: SECRET })).endpoint).toBe('http://localhost:8787/exec');
  });

  it('marks a newly saved configuration as unverified', async () => {
    const settings = await getSettings();
    expect(settings.cloud.lastStatus).toBe('unverified');
    expect(settings.cloud.endpoint).toContain('reminders.example');
  });
});

describe('queue processing', () => {
  it('signs requests and drains a successful queue', async () => {
    const reminder = await seedReminder();
    await enqueueOp({
      cloudId: reminder.cloudId,
      taskRef: reminder.taskRef,
      op: 'register',
      payload: { action: 'register', reminderId: reminder.cloudId, taskRef: reminder.taskRef, fireAtUtc: reminder.fireAt },
    });
    const fetchImpl = cloudFetch(() => okResponse());
    const result = await processQueue({ fetchImpl, now: NOW });
    expect(result.processed).toBe(1);
    expect(fetchImpl.calls).toHaveLength(1);

    const { body } = fetchImpl.calls[0];
    expect(body.v).toBe(1);
    expect(body.sig).toMatch(/^[a-f0-9]{64}$/);
    expect(body.payload).not.toContain('title');
    expect(JSON.stringify(body)).not.toContain(SECRET);
    const expected = createHmac('sha256', SECRET).update(`${body.ts}.${body.nonce}.${body.payload}`).digest('hex');
    expect(body.sig).toBe(expected);

    expect(await getQueue()).toHaveLength(0);
    const [updated] = await getAllByIndex('reminders', 'by_cloudId', reminder.cloudId);
    expect(updated.status).toBe('scheduled');
    expect(updated.syncState).toBe('synced');
    expect((await getSettings()).cloud.lastStatus).toBe('connected');
  });

  it('coalesces register + cancel into a single cancel request', async () => {
    const reminder = await seedReminder();
    await enqueueOp({ cloudId: reminder.cloudId, taskRef: reminder.taskRef, op: 'register', payload: { action: 'register', reminderId: reminder.cloudId, taskRef: reminder.taskRef, fireAtUtc: reminder.fireAt } });
    await enqueueOp({ cloudId: reminder.cloudId, taskRef: reminder.taskRef, op: 'cancel', payload: { action: 'cancel', reminderId: reminder.cloudId } });
    const queue = await getQueue();
    expect(queue).toHaveLength(1);
    expect(queue[0].op).toBe('cancel');
    const fetchImpl = cloudFetch(() => okResponse({ status: 'CANCELLED' }));
    await processQueue({ fetchImpl, now: NOW });
    expect(fetchImpl.calls).toHaveLength(1);
    expect(JSON.parse(fetchImpl.calls[0].body.payload).action).toBe('cancel');
  });

  it('handles cancelTask entries', async () => {
    await seedReminder();
    const { enqueueCancelTask } = await import('../../src/services/sync.js');
    await enqueueCancelTask('t_ref_1');
    const fetchImpl = cloudFetch(() => okResponse({ cancelled: 1 }));
    await processQueue({ fetchImpl, now: NOW });
    expect(JSON.parse(fetchImpl.calls[0].body.payload).action).toBe('cancelTask');
    expect(await getQueue()).toHaveLength(0);
  });

  it('stops on authorization errors and keeps the queue', async () => {
    const reminder = await seedReminder();
    await enqueueOp({ cloudId: reminder.cloudId, taskRef: reminder.taskRef, op: 'register', payload: { action: 'register', reminderId: reminder.cloudId, taskRef: reminder.taskRef, fireAtUtc: reminder.fireAt } });
    const fetchImpl = cloudFetch(() => ({ ok: false, status: 403, text: async () => 'denied' }));
    const result = await processQueue({ fetchImpl, now: NOW });
    expect(result.stopped).toBe('authorization_required');
    expect((await getSettings()).cloud.lastStatus).toBe('authorization_required');
    expect(await getQueue()).toHaveLength(1);
  });

  it('stops on network failures', async () => {
    const reminder = await seedReminder();
    await enqueueOp({ cloudId: reminder.cloudId, taskRef: reminder.taskRef, op: 'register', payload: { action: 'register', reminderId: reminder.cloudId, taskRef: reminder.taskRef, fireAtUtc: reminder.fireAt } });
    const fetchImpl = async () => {
      throw new TypeError('Failed to fetch');
    };
    const result = await processQueue({ fetchImpl, now: NOW });
    expect(result.stopped).toBe('unavailable');
    expect((await getSettings()).cloud.lastStatus).toBe('unavailable');
    expect(await getQueue()).toHaveLength(1);
  });

  it('backs off on retryable server errors', async () => {
    const reminder = await seedReminder();
    await enqueueOp({ cloudId: reminder.cloudId, taskRef: reminder.taskRef, op: 'register', payload: { action: 'register', reminderId: reminder.cloudId, taskRef: reminder.taskRef, fireAtUtc: reminder.fireAt } });
    const fetchImpl = cloudFetch(() => ({ ok: false, status: 500, text: async () => JSON.stringify({ ok: false, error: { code: 'internal', message: 'boom' } }) }));
    const result = await processQueue({ fetchImpl, now: NOW });
    expect(result.stopped).toBe('retry');
    const queue = await getQueue();
    expect(queue[0].attempts).toBe(1);
    expect(queue[0].nextAttemptAt).toBeTruthy();
    expect((await getSettings()).cloud.lastStatus).toBe('sync_failed');
    // A second run before the backoff expires does nothing.
    const again = await processQueue({ fetchImpl, now: NOW });
    expect(again.processed).toBe(0);
    expect(fetchImpl.calls).toHaveLength(1);
  });

  it('marks permanent failures but continues with later entries', async () => {
    const first = await seedReminder({ cloudId: 'cloud-a' });
    const second = await seedReminder({ cloudId: 'cloud-b' });
    for (const reminder of [first, second]) {
      await enqueueOp({ cloudId: reminder.cloudId, taskRef: reminder.taskRef, op: 'register', payload: { action: 'register', reminderId: reminder.cloudId, taskRef: reminder.taskRef, fireAtUtc: reminder.fireAt } });
    }
    let call = 0;
    const fetchImpl = cloudFetch(() => {
      call += 1;
      if (call === 1) {
        return { ok: false, status: 400, text: async () => JSON.stringify({ ok: false, error: { code: 'validation', message: 'bad request' } }) };
      }
      return okResponse();
    });
    const result = await processQueue({ fetchImpl, now: NOW });
    expect(result.failed).toBe(1);
    expect(result.processed).toBe(1);
    const queue = await getQueue();
    expect(queue).toHaveLength(1);
    expect(queue[0].status).toBe('failed');
  });

  it('skips when offline', async () => {
    vi.stubGlobal('navigator', { onLine: false });
    await seedReminder();
    const fetchImpl = cloudFetch(() => okResponse());
    const result = await processQueue({ fetchImpl, now: NOW });
    expect(result).toEqual({ processed: 0, skipped: 'offline' });
    expect(fetchImpl.calls).toHaveLength(0);
  });

  it('skips when the cloud is not configured', async () => {
    await saveCloudConfig({ endpoint: 'https://reminders.example/exec', secret: SECRET });
    await import('../../src/services/sync.js').then(({ clearCloudConfig }) => clearCloudConfig());
    const fetchImpl = cloudFetch(() => okResponse());
    const result = await processQueue({ fetchImpl, now: NOW });
    expect(result).toEqual({ processed: 0, skipped: 'not_configured' });
  });

  it('supports retrying and discarding failed entries', async () => {
    const reminder = await seedReminder();
    await enqueueOp({ cloudId: reminder.cloudId, taskRef: reminder.taskRef, op: 'register', payload: { action: 'register', reminderId: reminder.cloudId, taskRef: reminder.taskRef, fireAtUtc: reminder.fireAt } });
    const fetchImpl = cloudFetch(() => ({ ok: false, status: 400, text: async () => JSON.stringify({ ok: false, error: { code: 'validation', message: 'bad' } }) }));
    await processQueue({ fetchImpl, now: NOW });
    const failed = (await getQueue())[0];
    expect(failed.status).toBe('failed');
    const retried = await retryQueueEntry(failed.id);
    expect(retried.status).toBe('queued');
    expect(retried.attempts).toBe(0);
    await discardQueueEntry(failed.id);
    expect(await getQueue()).toHaveLength(0);
  });
});

describe('connection helpers', () => {
  it('checks the connection through an authenticated health call', async () => {
    const fetchImpl = cloudFetch(() => okResponse({ status: 'ok' }));
    const result = await checkConnection({ fetchImpl });
    expect(result.ok).toBe(true);
    expect((await getSettings()).cloud.lastStatus).toBe('connected');
  });

  it('records failed connection checks', async () => {
    const fetchImpl = async () => {
      throw new TypeError('offline');
    };
    const result = await checkConnection({ fetchImpl });
    expect(result.ok).toBe(false);
    expect(result.status).toBe('unavailable');
    expect((await getSettings()).cloud.lastStatus).toBe('unavailable');
  });

  it('sends a test email through the backend', async () => {
    const fetchImpl = cloudFetch(() => okResponse({ sentTo: 'ow***@example.com' }));
    const result = await sendTestEmail({ fetchImpl });
    expect(result.ok).toBe(true);
    expect(JSON.parse(fetchImpl.calls[0].body.payload).action).toBe('testEmail');
  });

  it('reads delivery counts from the cloud status action', async () => {
    const counts = { PENDING: 2, SENT: 3, FAILED: 0, CANCELLED: 1, EXPIRED: 0, UNKNOWN: 0, RETRY_EXHAUSTED: 0 };
    const fetchImpl = cloudFetch(() => okResponse({ counts, total: 6 }));
    const result = await fetchCloudStatus({ fetchImpl });
    expect(result.ok).toBe(true);
    expect(result.data.counts).toEqual(counts);
    expect(JSON.parse(fetchImpl.calls[0].body.payload).action).toBe('status');
  });

  it('reports queue counts', async () => {
    const reminder = await seedReminder();
    await enqueueOp({ cloudId: reminder.cloudId, taskRef: reminder.taskRef, op: 'register', payload: { action: 'register', reminderId: reminder.cloudId, taskRef: reminder.taskRef, fireAtUtc: reminder.fireAt } });
    expect(await getQueueCounts()).toEqual({ total: 1, failed: 0, pending: 1 });
  });
});
