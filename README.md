# Subq Todo

A local-first personal to-do manager with **email reminders that keep working when your laptop is off**.

Tasks, descriptions, notes, categories and history live only in your browser's IndexedDB. Google Apps Script receives **only opaque reminder metadata** (a random reminder id, a random task reference, a UTC fire time and a delivery status) and sends **generic** reminder emails through `MailApp` — never task titles or notes.

No accounts, no tracking, no paid services.

---

## Features

- **Local-first task management**: quick add, full task editor (description, private notes, deadline, priority, category), search, filters, sorting, Today / Upcoming / Overdue / Completed / Archived views, categories page, light/dark/system theme.
- **Flexible email reminders**:
  - *Before deadline*: multiple offsets (presets from 10 minutes to 1 day before, plus custom minutes/hours/days).
  - *Custom time*: one exact date and time.
  - Editing a deadline moves the existing reminders instead of duplicating them; completing or deleting a task cancels its outstanding reminders.
- **Offline-friendly PWA**: installable, app shell cached by a service worker, reminder changes queued locally while offline and synced automatically when back online.
- **Signed cloud sync**: every request to Apps Script is authenticated with HMAC-SHA256 (`timestamp.nonce.payload`), protected against replays and rate limited.
- **Backups**: automatic local snapshots, manual snapshots, portable JSON export/import (merge or replace), and optional writes to a folder you pick in Chromium. Exports never include the shared secret or endpoint URL.

---

## Requirements

- Node.js 18+ (for the local static server and test suite).
- A modern browser with IndexedDB (Chrome/Chromium, Edge, Firefox, Safari).
- **Optional, for email reminders**: a Google account and 10–15 minutes to deploy the included Apps Script backend. Everything else works without Google.
- **Optional, for folder backups**: Chrome/Chromium or Edge (File System Access API).

---

## Quick start

```bash
npm ci          # install dependencies
npm run dev     # serves the PWA at http://localhost:4173
```

Open <http://localhost:4173>. Without a reminder backend configured the app works completely offline: tasks are saved locally and reminder changes wait in the sync queue until you connect the service.

To use a different port: `PORT=8080 npm run dev` or `npm run dev -- --port 8080`.

> Use `http://localhost` (a secure context) rather than a plain `file://` URL so service workers and WebCrypto (needed for request signing) are available.

---

## Enable email reminders

The cloud backend lives in [`google-apps-script/`](google-apps-script/README.md). Short version:

1. Create a Google Sheet → **Extensions → Apps Script**.
2. Copy the six `.gs` files and `appsscript.json` from `google-apps-script/` into the script editor.
3. Set Script Properties:
   - `SHARED_SECRET` — a long random string (≥ 16 chars, 32+ recommended), e.g. `openssl rand -hex 32`.
   - `REMINDER_EMAIL` — optional; defaults to the script owner's Gmail address.
4. Run **`setup`** once and authorize Sheets, triggers and MailApp (send-only). Run **`sendTestEmailFromEditor`** to confirm mail delivery.
5. **Deploy → New deployment → Web app**: execute as **Me**, access **Anyone** (all requests are protected by the HMAC shared secret).
6. In the PWA go to **Settings → Gmail reminders**, paste the `/exec` web app URL and the *same* `SHARED_SECRET`, click **Save**, then **Check connection** and **Send test email**.
7. Create a task with a deadline and a reminder mode. Reminders are registered in the Sheet immediately; the one-minute `processDueReminders` trigger sends the generic email when they are due.

Full step-by-step instructions, API description, reliability semantics and troubleshooting are in [`google-apps-script/README.md`](google-apps-script/README.md).

### Privacy model

| Data | Stored where |
| --- | --- |
| Tasks, notes, descriptions, history, categories | IndexedDB on your device only |
| Reminder id, opaque `taskRef`, UTC fire time, status | `Reminders` sheet in your Google Sheet |
| Shared secret | Apps Script Script Properties + IndexedDB on your device (never in backups or logs) |
| Email contents | Generic text; no task details |

---

## Using the app

- **Add a task**: click **New task** anywhere, or use the dashboard's quick-add field (press Enter). Quick-add creates an inbox task with no deadline/reminder; use the full dialog to set a deadline and reminders.
- **Reminders**: choose *Before deadline* (one or more offsets) or *Custom time*. A reminder must be in the future to be scheduled; past reminders are skipped.
- **Complete / delete**: outstanding cloud reminders are cancelled automatically. Reopening a completed task reschedules future reminders.
- **Categories**: type a category name in the task dialog or manage labels on the Categories page.
- **Sync status**: the top bar chip shows `Synced`, `N queued`, `N sync failed`, or `Offline`. **Settings → Synchronization** shows the queue with per-entry retry/discard controls.
- **Backups**: **Settings → Backups** creates snapshots and exports/imports JSON. Importing supports *Merge* (newer tasks win) and *Replace all*.

---

## Development & testing

```bash
npm run check        # syntax check every browser module and sw.js
npm test             # unit + integration tests (Vitest, fake-indexeddb, happy-dom)
npm run test:e2e     # Playwright browser tests (task lifecycle, mobile, offline PWA, visuals)
npx playwright install chromium   # one-time browser download if Playwright asks
npm run icons        # regenerate PWA icons from assets/icons/icon.svg
```

The E2E suite intercepts the Apps Script endpoint with a local mock, so no real emails are sent. It also regenerates screenshots in `artifacts/screenshots/`.

### Project structure

```
index.html                  App shell (theme applied before first paint)
manifest.json, sw.js        PWA manifest and app-shell service worker
scripts/serve.mjs           Zero-dependency static dev server
src/app.js                  Navigation shell, routing, startup maintenance
src/database/               IndexedDB wrapper, tasks/settings repositories, backups
src/domain/                 Pure logic: validation, reminder plan/diff, sync queue, queries
src/services/               Task orchestration, reminder reconciliation, cloud sync, theme
src/components/             Task dialog, task rows, modal, toasts, icons
src/pages/                  Dashboard, task lists, categories, settings
google-apps-script/         Apps Script backend (Sheets + MailApp) and its own README
tests/                      Unit, integration and Playwright E2E suites
```

---

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| Tasks are not saved after reload | Check that site data / IndexedDB is allowed (private modes may block it). |
| Settings says *Authorization required* | The secret doesn't match Script Properties, or the web app isn't deployed with access "Anyone". |
| *Request timestamp is outside the allowed window* | Your system clock is off by more than 5 minutes. |
| Reminders show as `N queued` | Configure the reminder service and check the connection; queued operations sync automatically when online. |
| No reminder emails | Check spam, `REMINDER_EMAIL`, MailApp quota, and that the one-minute `processDueReminders` trigger exists (run `setup()` again). |
| Playwright cannot find Chromium | Run `npx playwright install chromium`. |
