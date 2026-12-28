import { test, expect } from '@playwright/test';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * End-to-end flows against the real app in Chromium.
 * The Google Apps Script endpoint is replaced by an intercepted local route,
 * so no real email is ever sent from automated tests.
 */

function fakeCloud(page) {
  const requests = [];
  page.route('**/cloud-mock', async (route) => {
    const envelope = JSON.parse(route.request().postData() ?? '{}');
    let payload = {};
    try {
      payload = JSON.parse(envelope.payload);
    } catch {
      payload = {};
    }
    requests.push(payload);
    let data = {};
    switch (payload.action) {
      case 'register':
        data = { reminderId: payload.reminderId, status: 'PENDING', fireAtUtc: payload.fireAtUtc, duplicate: false };
        break;
      case 'update':
        data = { reminderId: payload.reminderId, status: 'PENDING', fireAtUtc: payload.fireAtUtc };
        break;
      case 'cancel':
        data = { reminderId: payload.reminderId, status: 'CANCELLED' };
        break;
      case 'cancelTask':
        data = { taskRef: payload.taskRef, cancelled: 1 };
        break;
      case 'health':
        data = { status: 'ok', service: 'subq-todo-reminders' };
        break;
      case 'status':
        data = { total: 1, counts: { PENDING: 1, SENT: 0, FAILED: 0, CANCELLED: 0, EXPIRED: 0, UNKNOWN: 0, RETRY_EXHAUSTED: 0 }, upcoming: [] };
        break;
      case 'testEmail':
        data = { sentTo: 'ow***@example.com' };
        break;
      default:
        data = {};
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      headers: { 'access-control-allow-origin': '*' },
      body: JSON.stringify({ ok: true, data }),
    });
  });
  return requests;
}

function localDateInput(date) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

async function configureCloud(page) {
  await page.getByRole('link', { name: 'Settings' }).click();
  await page.locator('#cloud-endpoint').fill('http://127.0.0.1:4173/cloud-mock');
  await page.locator('#cloud-secret').fill('e2e-secret-e2e-secret-e2e-secret');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.locator('#reminders .status-pill')).toContainText('Configured, not verified');
  await page.getByRole('button', { name: 'Check connection' }).click();
  await expect(page.locator('#reminders .status-pill')).toContainText('Connected');
}

async function createTaskWithReminders(page, { title, description = '', daysAhead = 3, time = '17:00', offsets = ['1 day before', '3 hours before'] }) {
  await page.getByRole('link', { name: 'All tasks' }).click();
  await page.locator('.page-header').getByRole('button', { name: 'New task' }).click();
  const modal = page.locator('.modal');
  await expect(modal).toBeVisible();
  await modal.getByLabel('Title').fill(title);
  if (description) await modal.getByLabel('Description').fill(description);
  await modal.locator('#task-deadline-date').fill(localDateInput(new Date(Date.now() + daysAhead * 86400000)));
  await modal.locator('#task-deadline-time').fill(time);
  await modal.locator('.mode-card', { hasText: 'Before deadline' }).click();
  for (const offset of offsets) await modal.locator('.chip', { hasText: offset }).click();
  await modal.locator('.priority-option', { hasText: 'High' }).click();
  await modal.getByLabel('Category').fill('Work');
  await modal.getByRole('button', { name: 'Create task' }).click();
  await expect(page.locator('.task-item', { hasText: title })).toBeVisible();
}

test('full task lifecycle: reminders, persistence, backup and restore', async ({ page }) => {
  const requests = fakeCloud(page);
  await page.goto('/');
  await expect(page.locator('.brand')).toBeVisible();
  await configureCloud(page);

  await createTaskWithReminders(page, {
    title: 'Prepare quarterly report',
    description: 'Numbers for the Q4 review',
  });

  // Three reminders were queued and registered (default 30 min + two presets).
  await expect.poll(() => requests.filter((request) => request.action === 'register').length).toBeGreaterThanOrEqual(3);

  // Refresh: the task persists in IndexedDB.
  await page.reload();
  await expect(page.locator('.task-item', { hasText: 'Prepare quarterly report' })).toBeVisible();

  // Edit the deadline: the reminder fire time is updated, not duplicated.
  await page.locator('.task-item', { hasText: 'Prepare quarterly report' }).locator('.task-title').click();
  const modal = page.locator('.modal');
  const newDate = new Date(Date.now() + 4 * 86400000);
  await modal.locator('#task-deadline-date').fill(localDateInput(newDate));
  await modal.locator('#task-deadline-time').fill('09:30');
  await modal.getByRole('button', { name: 'Save changes' }).click();
  await expect.poll(() => requests.filter((request) => request.action === 'update').length).toBeGreaterThanOrEqual(3);
  const deadlineMs = Date.parse(`${localDateInput(newDate)}T09:30`);
  const expectedFireTimes = [1440, 180, 30].map((minutes) => deadlineMs - minutes * 60000);
  for (const request of requests.filter((item) => item.action === 'update')) {
    expect(expectedFireTimes).toContain(Date.parse(request.fireAtUtc));
  }

  // Complete: outstanding reminders are cancelled.
  await page.locator('.task-item', { hasText: 'Prepare quarterly report' }).locator('.task-check').click();
  await expect.poll(() => requests.filter((request) => request.action === 'cancel').length).toBeGreaterThanOrEqual(3);
  await page.getByRole('link', { name: 'Completed' }).click();
  await expect(page.locator('.task-item', { hasText: 'Prepare quarterly report' })).toBeVisible();

  // Export a backup and confirm it contains the task but not the cloud secret.
  await page.getByRole('link', { name: 'Settings' }).click();
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export JSON' }).click();
  const download = await downloadPromise;
  const backupPath = join(mkdtempSync(join(tmpdir(), 'subq-e2e-')), 'backup.json');
  await download.saveAs(backupPath);
  const backup = JSON.parse(readFileSync(backupPath, 'utf8'));
  expect(backup.tasks.some((task) => task.title === 'Prepare quarterly report')).toBe(true);
  expect(JSON.stringify(backup)).not.toContain('e2e-secret');

  // Wipe local data (two confirmations), then verify the app is empty.
  await page.getByRole('button', { name: 'Delete all data' }).click();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('button', { name: 'Delete everything' }).click();
  await page.getByRole('link', { name: 'All tasks' }).click();
  await expect(page.getByText('No tasks yet')).toBeVisible();

  // Import the backup: preview modal, then replace.
  await page.getByRole('link', { name: 'Settings' }).click();
  const chooserPromise = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Import JSON' }).click();
  const chooser = await chooserPromise;
  await chooser.setFiles(backupPath);
  const importModal = page.locator('.modal');
  await expect(importModal).toContainText('Import backup');
  await expect(importModal).toContainText('Tasks');
  await importModal.getByRole('button', { name: 'Replace all' }).click();
  await expect(page.getByText(/Imported \d+ tasks/)).toBeVisible();
  await page.getByRole('link', { name: 'Completed' }).click();
  await expect(page.locator('.task-item', { hasText: 'Prepare quarterly report' })).toBeVisible();
});

test('mobile layout, navigation drawer and theme persistence', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await expect(page.locator('.menu-button')).toBeVisible();
  const sidebar = page.locator('#sidebar');
  await expect(sidebar).not.toHaveClass(/is-open/);

  await page.locator('.menu-button').click();
  await expect(sidebar).toHaveClass(/is-open/);
  await page.locator('#sidebar').getByRole('link', { name: 'Today', exact: true }).click();
  await expect(sidebar).not.toHaveClass(/is-open/);
  await expect(page).toHaveURL(/#\/today/);

  await page.locator('.menu-button').click();
  await page.locator('.theme-toggle').click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');

  await page.locator('.menu-button').click();
  await page.locator('.theme-toggle').click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
});

test('redesigned navigation, inbox, collapse and cloud delivery status', async ({ page }) => {
  const requests = fakeCloud(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');

  // Collapsible sidebar persists across reloads.
  await page.locator('.sidebar-collapse').click();
  await expect(page.locator('body')).toHaveClass(/sidebar-collapsed/);
  await page.reload();
  await expect(page.locator('body')).toHaveClass(/sidebar-collapsed/);
  await page.locator('.sidebar-collapse').click();
  await expect(page.locator('body')).not.toHaveClass(/sidebar-collapsed/);

  // Quick add places a task in Inbox and updates the sidebar count.
  await page.locator('.quick-add-input').fill('Sort the inbox');
  await page.locator('.quick-add').getByRole('button', { name: 'Add' }).click();
  await expect(page.locator('#sidebar .nav-link[data-path="/inbox"] .nav-count')).toHaveText('1');
  await page.locator('#sidebar').getByRole('link', { name: 'Inbox' }).click();
  await expect(page.locator('.task-item', { hasText: 'Sort the inbox' })).toBeVisible();

  // Overflow context menu offers task actions.
  await page.locator('.task-item', { hasText: 'Sort the inbox' }).locator('.task-more').click();
  await expect(page.locator('.task-menu')).toBeVisible();
  await page.locator('.task-menu').getByRole('button', { name: 'Edit task' }).click();
  await expect(page.locator('.modal')).toBeVisible();
  await page.locator('.modal').getByRole('button', { name: 'Cancel' }).click();

  // Settings can refresh delivery counts from the cloud status action.
  await configureCloud(page);
  await page.getByRole('button', { name: 'Cloud status' }).click();
  await expect(page.locator('#cloud-status-summary .delivery-pill').first()).toBeVisible();
  expect(requests.some((request) => request.action === 'status')).toBe(true);
});

test('desktop-runtime compatibility: no service worker, WebCrypto and IndexedDB persistence', async ({ page }) => {
  fakeCloud(page);
  // Mirrors the Tauri 2 runtime: __TAURI_INTERNALS__ present, no service worker,
  // local bundled assets, WebCrypto for HMAC signing and IndexedDB for storage.
  await page.addInitScript(() => {
    window.__TAURI_INTERNALS__ = {};
    window.__swRegisterCalls = 0;
    if (navigator.serviceWorker) {
      const original = navigator.serviceWorker.register.bind(navigator.serviceWorker);
      navigator.serviceWorker.register = (...args) => {
        window.__swRegisterCalls += 1;
        return original(...args);
      };
    }
  });
  await page.goto('/');
  await expect(page.locator('.brand')).toBeVisible();
  expect(await page.evaluate(() => window.__swRegisterCalls)).toBe(0);

  const cryptoOk = await page.evaluate(async () => {
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode('desktop-test-secret-1234'), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode('1.nonce.payload'));
    return Array.from(new Uint8Array(sig)).length === 32;
  });
  expect(cryptoOk).toBe(true);

  await configureCloud(page);
  await page.locator('#sidebar').getByRole('link', { name: 'Dashboard' }).click();
  await page.locator('.quick-add-input').fill('Desktop persisted task');
  await page.locator('.quick-add').getByRole('button', { name: 'Add' }).click();
  await page.locator('#sidebar').getByRole('link', { name: 'All tasks' }).click();
  await expect(page.locator('.task-item', { hasText: 'Desktop persisted task' })).toBeVisible();

  await page.reload();
  await expect(page.locator('.task-item', { hasText: 'Desktop persisted task' })).toBeVisible();
  await page.getByRole('link', { name: 'Settings' }).click();
  await expect(page.locator('#cloud-endpoint')).toHaveValue('http://127.0.0.1:4173/cloud-mock');
});

test.describe('offline PWA', () => {
  test.use({ serviceWorkers: 'allow' });

  test('loads offline after install and syncs queued reminders when back online', async ({ page, context }) => {
    const requests = fakeCloud(page);
    await page.goto('/');
    await configureCloud(page);

    await page.evaluate(async () => {
      await navigator.serviceWorker.ready;
    });
    await page.waitForFunction(() => navigator.serviceWorker.controller !== null, null, { timeout: 20_000 });

    await context.setOffline(true);
    await expect(page.locator('.status-chip-label')).toHaveText('Offline');

    await page.getByRole('link', { name: 'All tasks' }).click();
    await page.locator('.page-header').getByRole('button', { name: 'New task' }).click();
    const modal = page.locator('.modal');
    await modal.getByLabel('Title').fill('Offline task');
    await modal.locator('#task-deadline-date').fill(localDateInput(new Date(Date.now() + 2 * 86400000)));
    await modal.locator('#task-deadline-time').fill('12:00');
    await modal.locator('.mode-card', { hasText: 'Before deadline' }).click();
    await modal.locator('.chip', { hasText: '1 hour before' }).click();
    await modal.getByRole('button', { name: 'Create task' }).click();
    await expect(page.locator('.task-item', { hasText: 'Offline task' })).toBeVisible();

    const before = requests.length;
    // Offline reload is served entirely by the service worker cache.
    await page.reload();
    await expect(page.locator('.brand')).toBeVisible();
    await page.getByRole('link', { name: 'All tasks' }).click();
    await expect(page.locator('.task-item', { hasText: 'Offline task' })).toBeVisible();

    await context.setOffline(false);
    await expect.poll(() => requests.length, { timeout: 20_000 }).toBeGreaterThan(before);
    expect(requests.some((request) => request.action === 'register')).toBe(true);
  });
});
