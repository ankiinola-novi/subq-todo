import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createBackendSandbox, reminderRows, TEST_SECRET } from '../helpers/appsScriptMocks.js';
import { freshDatabase, dropDatabase } from '../helpers/db.js';
import { saveCloudConfig, processQueue } from '../../src/services/sync.js';
import { saveTask, toggleTaskCompleted } from '../../src/services/taskService.js';
import { getRemindersForTask } from '../../src/services/reminders.js';

/**
 * End-to-end bridge between the browser app and the real Apps Script backend:
 * a task created through saveTask() is signed by the frontend, accepted by
 * doPost(), and delivered by processDueReminders() through MailApp.
 */
const ENDPOINT = 'https://script.google.com/macros/s/test-deployment/exec';
const TITLE = 'Confidential quarterly report';

function backendFetch(app) {
  return async (url, options) => {
    expect(url).toBe(ENDPOINT);
    expect(options.method).toBe('POST');
    const output = app.sandbox.doPost({ postData: { contents: options.body } });
    return { ok: true, status: 200, text: async () => output.getContent() };
  };
}

beforeEach(async () => {
  await freshDatabase();
  await saveCloudConfig({ endpoint: ENDPOINT, secret: TEST_SECRET });
});

afterEach(async () => {
  await dropDatabase();
});

describe('task creation to email notification', () => {
  it('registers a reminder and sends a generic email when it becomes due', async () => {
    const app = createBackendSandbox();
    const fetchImpl = backendFetch(app);
    const deadline = new Date(Date.now() + 2 * 3600 * 1000).toISOString();

    const { task, warnings } = await saveTask({
      title: TITLE,
      deadline,
      reminderMode: 'offsets',
      reminderOffsets: [30],
    });
    expect(warnings).toEqual([]);

    const [reminder] = await getRemindersForTask(task.id);
    expect(reminder.status).toBe('pending');
    expect(reminder.fireAt).toBe(new Date(Date.parse(deadline) - 30 * 60000).toISOString());

    const result = await processQueue({ fetchImpl });
    expect(result.processed).toBe(1);
    expect((await getRemindersForTask(task.id))[0].status).toBe('scheduled');

    const rows = reminderRows(app.sandbox);
    expect(rows).toHaveLength(1);
    expect(rows[0][3]).toBe('PENDING');
    expect(rows[0][1]).toBe(task.taskRef);
    expect(JSON.stringify(rows)).not.toContain(TITLE);
    expect(JSON.stringify(app.mocks.spreadsheet.getSheetByName('Log')?.rows ?? [])).not.toContain(TITLE);

    // Simulate time passing until the scheduled fire time.
    const sheet = app.mocks.spreadsheet.getSheetByName('Reminders');
    sheet.rows[1][2] = new Date(Date.now() - 60 * 1000).toISOString();
    const run = app.sandbox.processDueReminders();

    expect(run.sent).toBe(1);
    expect(app.mocks.mail.sent).toHaveLength(1);
    expect(app.mocks.mail.sent[0]).toMatchObject({
      to: 'owner@example.com',
      subject: 'Task Reminder',
    });
    expect(app.mocks.mail.sent[0].body).not.toContain(TITLE);
    expect(reminderRows(app.sandbox)[0][3]).toBe('SENT');
  });

  it('cancels the backend reminder when the task is completed', async () => {
    const app = createBackendSandbox();
    const fetchImpl = backendFetch(app);
    const deadline = new Date(Date.now() + 2 * 3600 * 1000).toISOString();

    const { task } = await saveTask({
      title: TITLE,
      deadline,
      reminderMode: 'custom',
      customReminderAt: new Date(Date.now() + 3600 * 1000).toISOString(),
    });
    expect((await processQueue({ fetchImpl })).processed).toBe(1);
    expect(reminderRows(app.sandbox)[0][3]).toBe('PENDING');

    await toggleTaskCompleted(task.id, true);
    expect((await processQueue({ fetchImpl })).processed).toBe(1);

    expect(reminderRows(app.sandbox)[0][3]).toBe('CANCELLED');
    const sheet = app.mocks.spreadsheet.getSheetByName('Reminders');
    sheet.rows[1][2] = new Date(Date.now() - 60 * 1000).toISOString();
    expect(app.sandbox.processDueReminders().sent).toBe(0);
    expect(app.mocks.mail.sent).toHaveLength(0);
  });
});
