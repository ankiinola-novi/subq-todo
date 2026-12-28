import { test, expect } from '@playwright/test';
import { mkdirSync } from 'node:fs';

const OUT = 'artifacts/screenshots';

test.beforeAll(() => {
  mkdirSync(OUT, { recursive: true });
});

async function seed(page) {
  await page.evaluate(async () => {
    const { createTask, setTaskCompleted } = await import('/src/database/tasks.js');
    const { reconcileTaskReminders } = await import('/src/services/reminders.js');
    const localDate = (days, hour) => {
      const date = new Date();
      date.setDate(date.getDate() + days);
      date.setHours(hour, 0, 0, 0);
      return date.toISOString();
    };
    const specs = [
      {
        title: 'Finish the quarterly report',
        description: 'Numbers, narrative and the appendix for the Q4 review.',
        category: 'Work',
        priority: 'high',
        deadline: localDate(0, 17),
        reminderMode: 'offsets',
        reminderOffsets: [1440, 60],
      },
      { title: 'Book dentist appointment', category: 'Health', priority: 'medium', deadline: localDate(1, 10), reminderMode: 'custom', customReminderAt: localDate(1, 9) },
      {
        title: 'Review the reminder architecture',
        description: 'Check retry semantics and the duplicate-send window.',
        category: 'Work',
        priority: 'high',
        deadline: localDate(3, 14),
        reminderMode: 'offsets',
        reminderOffsets: [30],
      },
      { title: 'Pick up dry cleaning', category: 'Errands', priority: 'low', deadline: localDate(2, 18) },
      { title: 'Read “Designing Data-Intensive Applications”', category: 'Learning', priority: 'low' },
      { title: 'Plan the weekend trip', description: 'Train times and a place to stay.', category: 'Personal', priority: 'medium', deadline: localDate(5, 12) },
    ];
    for (const spec of specs) {
      const task = await createTask(spec);
      await reconcileTaskReminders(task);
    }
    const done = await createTask({ title: 'Renew the domain certificate', category: 'Work', priority: 'medium' });
    await setTaskCompleted(done.id, true);
  });
}

test('desktop light and dark', async ({ page }) => {
  await page.goto('/');
  await seed(page);
  await page.reload();
  await expect(page.locator('.stat-card').first()).toBeVisible();
  await page.screenshot({ path: `${OUT}/desktop-dashboard-light.png`, fullPage: true });

  await page.getByRole('link', { name: 'All tasks' }).click();
  await expect(page.locator('.task-item').first()).toBeVisible();
  await page.screenshot({ path: `${OUT}/desktop-tasks-light.png`, fullPage: true });

  await page.locator('.theme-toggle').click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.screenshot({ path: `${OUT}/desktop-tasks-dark.png`, fullPage: true });

  await page.locator('.task-item').first().locator('.task-title').click();
  await expect(page.locator('.modal')).toBeVisible();
  await page.locator('#task-deadline-date').fill('2026-12-24');
  await page.screenshot({ path: `${OUT}/desktop-task-modal-dark.png` });
  await page.locator('.modal-header .icon-button').click();

  await page.getByRole('link', { name: 'Settings' }).click();
  await expect(page.locator('.settings-sections')).toBeVisible();
  await page.screenshot({ path: `${OUT}/desktop-settings-dark.png`, fullPage: true });
});

test('mobile light', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await seed(page);
  await page.reload();
  await expect(page.locator('.stat-card').first()).toBeVisible();
  await page.screenshot({ path: `${OUT}/mobile-dashboard-light.png`, fullPage: true });
  await page.locator('.menu-button').click();
  await expect(page.locator('#sidebar')).toHaveClass(/is-open/);
  // Finish the drawer's slide-in transition before capturing the screenshot.
  await page.locator('#sidebar').evaluate((el) => el.getAnimations().forEach((animation) => animation.finish()));
  await page.screenshot({ path: `${OUT}/mobile-drawer-light.png` });
});
