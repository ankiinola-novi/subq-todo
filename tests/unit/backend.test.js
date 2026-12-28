import { beforeEach, describe, expect, it } from 'vitest';
import {
  TEST_SECRET,
  callBackend,
  callBackendRaw,
  createBackendSandbox,
  reminderRows,
  signEnvelope,
} from '../helpers/appsScriptMocks.js';

let app;
let post;

const REMINDER_ID = '11111111-2222-4333-8444-555555555555';
const TASK_REF = 't_abcdef123456';
const FIRE_AT = '2026-12-20T17:00:00.000Z';

function reminderPayload(overrides = {}) {
  return { action: 'register', reminderId: REMINDER_ID, taskRef: TASK_REF, fireAtUtc: FIRE_AT, ...overrides };
}

function pastIso(minutesAgo = 5) {
  return new Date(Date.now() - minutesAgo * 60000).toISOString();
}

beforeEach(() => {
  app = createBackendSandbox();
  post = (payload, options = {}) => callBackend(app.sandbox, payload, { secret: TEST_SECRET, ...options });
});

describe('authentication', () => {
  it('answers an authenticated health check', () => {
    const response = post({ action: 'health' });
    expect(response.ok).toBe(true);
    expect(response.data.status).toBe('ok');
    expect(response.data.service).toBe('subq-todo-reminders');
  });

  it('rejects a bad signature', () => {
    const response = post({ action: 'health' }, { secret: 'wrong-secret-wrong-secret-wrong' });
    expect(response.ok).toBe(false);
    expect(response.error.code).toBe('unauthorized');
    expect(response.error.message).not.toMatch(/test-secret/);
  });

  it('rejects stale timestamps', () => {
    const response = post({ action: 'health' }, { ts: Math.floor(Date.now() / 1000) - 400 });
    expect(response.ok).toBe(false);
    expect(response.error.code).toBe('unauthorized');
  });

  it('rejects replayed nonces', () => {
    const nonce = 'aaaaaaaaaaaaaaaaaaaaaaaa';
    expect(post({ action: 'health' }, { nonce }).ok).toBe(true);
    const replay = post({ action: 'health' }, { nonce });
    expect(replay.ok).toBe(false);
    expect(replay.error.code).toBe('unauthorized');
  });

  it('rejects malformed envelopes', () => {
    expect(callBackendRaw(app.sandbox, '{oops').error.code).toBe('validation');
    expect(callBackendRaw(app.sandbox, JSON.stringify({ v: 1 })).error.code).toBe('validation');
    const tooShortNonce = signEnvelope({ action: 'health' }, { nonce: 'short' });
    expect(JSON.parse(app.sandbox.doPost({ postData: { contents: JSON.stringify(tooShortNonce) } }).getContent()).error.code).toBe('validation');
  });

  it('rejects unknown actions', () => {
    const response = post({ action: 'launchMissiles' });
    expect(response.ok).toBe(false);
    expect(response.error.code).toBe('validation');
  });

  it('rate limits repeated requests', () => {
    app.sandbox.CONFIG.RATE_LIMIT_PER_MINUTE = 1;
    expect(post({ action: 'health' }).ok).toBe(true);
    const limited = post({ action: 'health' });
    expect(limited.ok).toBe(false);
    expect(limited.error.code).toBe('rate_limited');
  });
});

describe('register', () => {
  it('stores minimal metadata and no task content', () => {
    const response = post(reminderPayload());
    expect(response.ok).toBe(true);
    expect(response.data).toMatchObject({ reminderId: REMINDER_ID, status: 'PENDING', duplicate: false });
    const rows = reminderRows(app.sandbox);
    expect(rows).toHaveLength(1);
    expect(rows[0][0]).toBe(REMINDER_ID);
    expect(rows[0][1]).toBe(TASK_REF);
    expect(rows[0][2]).toBe(FIRE_AT);
    expect(rows[0][3]).toBe('PENDING');
    expect(rows[0][4]).toBeTruthy();
    expect(rows[0][7]).toBe(0);
  });

  it('refuses requests that contain task content fields', () => {
    const response = post(reminderPayload({ title: 'Super secret task', notes: 'private' }));
    expect(response.ok).toBe(false);
    expect(response.error.code).toBe('validation');
    expect(JSON.stringify(app.mocks.spreadsheet.getSheetByName('Reminders')?.rows ?? [])).not.toContain('Super secret');
  });

  it('is idempotent by reminder id', () => {
    post(reminderPayload());
    const again = post(reminderPayload());
    expect(again.data.duplicate).toBe(true);
    expect(reminderRows(app.sandbox)).toHaveLength(1);
  });

  it('updates the fire time of an existing pending reminder', () => {
    post(reminderPayload());
    const moved = post(reminderPayload({ fireAtUtc: '2026-12-21T17:00:00.000Z' }));
    expect(moved.ok).toBe(true);
    const rows = reminderRows(app.sandbox);
    expect(rows).toHaveLength(1);
    expect(rows[0][2]).toBe('2026-12-21T17:00:00.000Z');
  });

  it('rejects reusing a reminder id for another task', () => {
    post(reminderPayload());
    const response = post(reminderPayload({ taskRef: 't_other_task_ref' }));
    expect(response.ok).toBe(false);
    expect(response.error.code).toBe('conflict');
  });

  it('normalizes offset timestamps to UTC', () => {
    const response = post(reminderPayload({ fireAtUtc: '2026-12-20T17:00:00-05:00' }));
    expect(response.data.fireAtUtc).toBe('2026-12-20T22:00:00.000Z');
    expect(reminderRows(app.sandbox)[0][2]).toBe('2026-12-20T22:00:00.000Z');
  });

  it('validates ids and timestamps', () => {
    const cases = [
      reminderPayload({ reminderId: 'bad id!' }),
      reminderPayload({ taskRef: 'x' }),
      reminderPayload({ fireAtUtc: 'not-a-date' }),
      reminderPayload({ fireAtUtc: '1999-01-01T00:00:00.000Z' }),
      { action: 'register' },
    ];
    for (const payload of cases) {
      const response = post(payload);
      expect(response.ok, JSON.stringify(payload)).toBe(false);
      expect(response.error.code).toBe('validation');
    }
    expect(reminderRows(app.sandbox)).toHaveLength(0);
  });
});

describe('update and cancel', () => {
  it('updates a reminder', () => {
    post(reminderPayload());
    const response = post({ action: 'update', reminderId: REMINDER_ID, fireAtUtc: '2026-12-22T10:00:00.000Z' });
    expect(response.ok).toBe(true);
    expect(reminderRows(app.sandbox)[0][2]).toBe('2026-12-22T10:00:00.000Z');
  });

  it('reports a missing reminder on update', () => {
    const response = post({ action: 'update', reminderId: '99999999-9999-4999-8999-999999999999', fireAtUtc: FIRE_AT });
    expect(response.ok).toBe(false);
    expect(response.error.code).toBe('not_found');
  });

  it('cancels a reminder idempotently', () => {
    post(reminderPayload());
    const response = post({ action: 'cancel', reminderId: REMINDER_ID });
    expect(response.data.status).toBe('CANCELLED');
    expect(reminderRows(app.sandbox)[0][3]).toBe('CANCELLED');
    const again = post({ action: 'cancel', reminderId: REMINDER_ID });
    expect(again.ok).toBe(true);
    const missing = post({ action: 'cancel', reminderId: '99999999-9999-4999-8999-999999999999' });
    expect(missing.data.notFound).toBe(true);
  });

  it('cancels every outstanding reminder of a task reference', () => {
    post(reminderPayload());
    post(reminderPayload({ reminderId: '22222222-2222-4222-8222-222222222222' }));
    post(reminderPayload({ reminderId: '33333333-3333-4333-8333-333333333333', taskRef: 't_other_task' }));
    const response = post({ action: 'cancelTask', taskRef: TASK_REF });
    expect(response.data.cancelled).toBe(2);
    const rows = reminderRows(app.sandbox);
    expect(rows.slice(0, 2).map((row) => row[3])).toEqual(['CANCELLED', 'CANCELLED']);
    expect(rows[2][3]).toBe('PENDING');
  });

  it('does not resurrect a sent reminder', () => {
    post(reminderPayload({ fireAtUtc: pastIso() }));
    app.sandbox.processDueReminders();
    const update = post({ action: 'update', reminderId: REMINDER_ID, fireAtUtc: FIRE_AT });
    expect(update.data.ignored).toBe(true);
    expect(update.data.status).toBe('SENT');
    const cancel = post({ action: 'cancel', reminderId: REMINDER_ID });
    expect(cancel.data.alreadySent).toBe(true);
    const register = post(reminderPayload({ fireAtUtc: FIRE_AT }));
    expect(register.data.duplicate).toBe(true);
    expect(register.data.status).toBe('SENT');
    expect(reminderRows(app.sandbox)).toHaveLength(1);
  });
});

describe('scheduled processing', () => {
  it('sends overdue reminders once and records the send', () => {
    post(reminderPayload({ fireAtUtc: pastIso() }));
    const run = app.sandbox.processDueReminders();
    expect(run.sent).toBe(1);
    expect(app.mocks.mail.sent).toHaveLength(1);
    expect(app.mocks.mail.sent[0]).toMatchObject({ to: 'owner@example.com', subject: 'Task Reminder' });
    // Generic HTML + plain-text fallback; no task content can leak.
    expect(app.mocks.mail.sent[0].body).toContain('Task Reminder');
    expect(app.mocks.mail.sent[0].htmlBody).toContain('<!doctype html>');
    expect(app.mocks.mail.sent[0].htmlBody).toContain('Subq Todo');
    expect(app.mocks.mail.sent[0].htmlBody).not.toContain(TASK_REF);
    expect(app.mocks.mail.sent[0].body).not.toContain(TASK_REF);
    const row = reminderRows(app.sandbox)[0];
    expect(row[3]).toBe('SENT');
    expect(row[6]).toBeTruthy();
    expect(app.sandbox.processDueReminders().sent).toBe(0);
    expect(app.mocks.mail.sent).toHaveLength(1);
  });

  it('does not send future reminders', () => {
    post(reminderPayload({ fireAtUtc: new Date(Date.now() + 3600000).toISOString() }));
    expect(app.sandbox.processDueReminders().sent).toBe(0);
    expect(app.mocks.mail.sent).toHaveLength(0);
  });

  it('retries quota failures after backoff and can succeed later', () => {
    app.mocks.mail.failWith = new Error('Quota exceeded for daily email quota');
    post(reminderPayload({ fireAtUtc: pastIso() }));
    const run = app.sandbox.processDueReminders();
    expect(run.sent).toBe(0);
    expect(run.failed).toBe(1);
    let row = reminderRows(app.sandbox)[0];
    expect(row[3]).toBe('FAILED');
    expect(row[7]).toBe(1);
    expect(row[8]).toContain('Quota');

    app.mocks.mail.failWith = null;
    app.sandbox.CONFIG.RETRY_BACKOFF_MINUTES = [0];
    const retry = app.sandbox.processDueReminders();
    expect(retry.sent).toBe(1);
    row = reminderRows(app.sandbox)[0];
    expect(row[3]).toBe('SENT');
    expect(app.mocks.mail.sent).toHaveLength(1);
  });

  it('never retries an ambiguous MailApp failure to prevent duplicate emails', () => {
    app.mocks.mail.failWith = new Error('Unexpected MailApp failure');
    post(reminderPayload({ fireAtUtc: pastIso() }));
    expect(app.sandbox.processDueReminders().sent).toBe(0);
    expect(reminderRows(app.sandbox)[0][3]).toBe('UNKNOWN');
    expect(reminderRows(app.sandbox)[0][8]).toContain('not retried');

    app.mocks.mail.failWith = null;
    app.sandbox.CONFIG.RETRY_BACKOFF_MINUTES = [0];
    expect(app.sandbox.processDueReminders().sent).toBe(0);
    expect(app.mocks.mail.sent).toHaveLength(0);
  });

  it('expires reminders that became too far past their fire time', () => {
    post(reminderPayload({ fireAtUtc: new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString() }));
    const run = app.sandbox.processDueReminders();
    expect(run.sent).toBe(0);
    expect(reminderRows(app.sandbox)[0][3]).toBe('EXPIRED');
    expect(app.mocks.mail.sent).toHaveLength(0);
  });

  it('stops retrying after the retry limit', () => {
    post(reminderPayload({ fireAtUtc: pastIso() }));
    const sheet = app.mocks.spreadsheet.getSheetByName('Reminders');
    sheet.rows[1][3] = 'FAILED';
    sheet.rows[1][7] = app.sandbox.CONFIG.MAX_RETRIES;
    sheet.rows[1][5] = new Date(0).toISOString();
    expect(app.sandbox.processDueReminders().sent).toBe(0);
    expect(app.mocks.mail.attempts).toBe(0);
  });

  it('stops the run on quota errors', () => {
    post(reminderPayload({ fireAtUtc: pastIso() }));
    post(reminderPayload({ reminderId: '22222222-2222-4222-8222-222222222222', fireAtUtc: pastIso() }));
    app.mocks.mail.failWith = new Error('Service invoked too many times: email');
    const run = app.sandbox.processDueReminders();
    expect(run.sent).toBe(0);
    expect(app.mocks.mail.attempts).toBe(1);
    const rows = reminderRows(app.sandbox);
    expect(rows[0][3]).toBe('FAILED');
    expect(rows[1][3]).toBe('PENDING');
  });

  it('skips the run while another execution holds the lock', () => {
    app.mocks.lock.forceBusy = true;
    const run = app.sandbox.processDueReminders();
    expect(run.skipped).toBe(true);
    const response = post(reminderPayload());
    expect(response.ok).toBe(false);
    expect(response.error.code).toBe('busy');
  });

  it('recovers stale SENDING rows as UNKNOWN without ever resending', () => {
    post(reminderPayload({ fireAtUtc: pastIso() }));
    const sheet = app.mocks.spreadsheet.getSheetByName('Reminders');
    sheet.rows[1][3] = 'SENDING';
    sheet.rows[1][5] = new Date(Date.now() - 20 * 60000).toISOString();
    const run = app.sandbox.processDueReminders();
    expect(run.sent).toBe(0);
    const row = reminderRows(app.sandbox)[0];
    expect(row[3]).toBe('UNKNOWN');
    expect(row[8]).toContain('delivery unknown');
    expect(app.mocks.mail.sent).toHaveLength(0);
    expect(app.sandbox.processDueReminders().sent).toBe(0);
    expect(app.mocks.mail.sent).toHaveLength(0);
  });
});

describe('status and test email', () => {
  it('returns minimal status counts', () => {
    post(reminderPayload());
    const response = post({ action: 'status', taskRef: TASK_REF });
    expect(response.ok).toBe(true);
    expect(response.data.total).toBe(1);
    expect(response.data.counts.PENDING).toBe(1);
    expect(response.data.upcoming[0].reminderId).toBe(REMINDER_ID);
    expect(response.data.upcoming[0]).not.toHaveProperty('taskTitle');
  });

  it('sends a real test email through MailApp and masks the address', () => {
    const response = post({ action: 'testEmail' });
    expect(response.ok).toBe(true);
    expect(response.data.sentTo).toBe('ow***@example.com');
    expect(app.mocks.mail.sent).toHaveLength(1);
    expect(app.mocks.mail.sent[0].subject).toBe('Subq Todo test reminder');
    expect(app.mocks.mail.sent[0].body).toContain('This is a test reminder');
    expect(app.mocks.mail.sent[0].htmlBody).toContain('<!doctype html>');
  });

  it('does not claim success when MailApp fails', () => {
    app.mocks.mail.failWith = new Error('Mail quota exceeded');
    const response = post({ action: 'testEmail' });
    expect(response.ok).toBe(false);
    expect(response.error.code).toBe('internal');
    expect(app.mocks.mail.sent).toHaveLength(0);
  });

  it('exposes a public liveness probe without any capability', () => {
    const output = app.sandbox.doGet();
    const body = JSON.parse(output.getContent());
    expect(body.ok).toBe(true);
    expect(body.data.status).toBe('up');
    expect(app.mocks.mail.attempts).toBe(0);
  });
});

describe('setup', () => {
  it('creates sheets and exactly one trigger', () => {
    const first = app.sandbox.setup();
    expect(first.secretConfigured).toBe(true);
    expect(first.trigger).toBe('created');
    expect(app.mocks.scriptTriggers).toHaveLength(1);
    const second = app.sandbox.setup();
    expect(second.trigger).toBe('exists');
    expect(app.mocks.scriptTriggers).toHaveLength(1);
    expect(app.sandbox.removeTrigger_()).toBe(1);
    expect(app.mocks.scriptTriggers).toHaveLength(0);
  });

  it('stores the intended recipient through Script Properties with validation', () => {
    const result = app.sandbox.configureReminderEmail('recipient@example.com');
    expect(result).toMatchObject({ configured: true, reminderEmail: 're***@example.com' });
    expect(app.mocks.properties.REMINDER_EMAIL).toBe('recipient@example.com');
    expect(() => app.sandbox.configureReminderEmail('not-an-email')).toThrow(/valid email/);
  });
});
