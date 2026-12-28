# Subq Todo

A local-first personal to-do manager with **email reminders that keep working when your laptop is off**.

Tasks, descriptions, notes, categories and history live only in your browser's IndexedDB. Google Apps Script receives **only opaque reminder metadata** (a random reminder id, a random task reference, a UTC fire time and a delivery status) and sends **generic HTML + plain-text reminder emails** through `MailApp` — never task titles, descriptions, notes or categories.

No accounts, no tracking, no paid services, no traditional backend server.

---

## Features

- **Local-first task management**: quick add, full task dialog (title, description, private notes, deadline, priority, category), Inbox, Today, Upcoming, Overdue, Completed, Archived, Categories, search, filters, sorting, light/dark/system theme.
- **Redesigned workspace**: charcoal/violet visual identity, collapsible sidebar with live counts, mobile drawer, context menus on task rows, grouped upcoming deadlines, recently updated tasks, meaningful productivity overview, cohesive Settings navigation.
- **Flexible email reminders**:
  - *Before deadline*: multiple offsets (10 min to 1 day before, plus custom minutes/hours/days).
  - *Custom time*: one exact date and time.
  - Editing a deadline moves existing reminders in place instead of duplicating them; completing or deleting a task cancels outstanding reminders; reopening reschedules eligible reminders.
- **Professional generic emails**: HTML template with inline styling and a plain-text fallback, delivered by your own Google account via Apps Script `MailApp`.
- **Duplicate-safe delivery**: quota/throttling failures retry with backoff; ambiguous failures and interrupted (`SENDING`) executions are marked `UNKNOWN` and never retried, preventing duplicate emails. Overdue reminders older than 60 minutes are marked `EXPIRED` rather than delivered late.
- **Offline-friendly PWA**: installable, app-shell cached by a service worker, reminder changes queued locally while offline and synced automatically when back online.
- **Signed cloud sync**: HMAC-SHA256 (`timestamp.nonce.payload`), ±5 minute timestamp window, single-use nonces, rate limiting and strict validation on the Apps Script side.
- **Backups**: automatic local snapshots, manual snapshots, portable JSON export/import (merge or replace), and optional writes to a folder you pick in Chromium. Exports never include the shared secret or endpoint URL.

---

## Requirements

- Node.js 18+ (local static server and test suite).
- Modern browser with IndexedDB (Chrome/Chromium, Edge, Firefox, Safari).
- **Optional, for email reminders**: a Google account (`novisor872@gmail.com` is the intended recipient) and 10–15 minutes to deploy the included Apps Script backend. All other features work without Google.
- **Optional, for folder backups**: Chrome/Chromium or Edge (File System Access API).

---

## Quick start

```bash
npm ci          # install dependencies
npm run dev     # serves the PWA at http://localhost:4173
```

Open <http://localhost:4173>. Without a reminder backend configured the app works completely offline: tasks are saved locally and reminder changes wait in the sync queue until you connect the service.

Custom port: `PORT=8080 npm run dev` or `npm run dev -- --port 8080`.

> Use `http://localhost` (a secure context) rather than a plain `file://` URL so service workers and WebCrypto (needed for request signing) are available.

---

## Enable email reminders for `novisor872@gmail.com`

The complete cloud backend lives in [`google-apps-script/`](google-apps-script/README.md). **Deployment and Google authorization have not been performed by this repository** — you must complete the interactive steps in your own Google account.

### Option A: guided `clasp` deployment (minimizes manual copying)

1. Create a Google Sheet (`sheets.new`) → **Extensions → Apps Script**.
2. In Apps Script → **Project Settings**, copy the **Script ID**.
3. Copy `google-apps-script/.clasp.json.example` to `google-apps-script/.clasp.json` and paste your Script ID (or pass `CLASP_SCRIPT_ID=<id>` to the command). This file is gitignored.
4. Authorize `clasp` interactively **yourself** (no passwords or tokens are requested or stored by this project):
   ```bash
   npx --yes @google/clasp login
   ```
5. Push the backend files, create sheets/trigger and set `REMINDER_EMAIL=novisor872@gmail.com` in Script Properties:
   ```bash
   npm run clasp:setup        # push + setup() + configureReminderEmail()
   npm run clasp:push         # only push .gs files after edits
   npm run clasp:email        # only set REMINDER_EMAIL
   ```
   `scripts/clasp-deploy.mjs` stops at the authorization step if `clasp` is not logged in; it never prints OAuth tokens or your shared secret.
6. In Apps Script → **Project Settings → Script Properties**, add `SHARED_SECRET` with a long random value (`openssl rand -hex 32`). **Never commit it.**
7. **Deploy → New deployment → Web app**: execute as **Me**, who has access **Anyone** (protected by the HMAC secret). Copy the `/exec` URL.
8. In the PWA: **Settings → Gmail reminders**, paste the `/exec` URL and the same `SHARED_SECRET`, click **Save**, **Check connection**, and **Send test email**. Confirm the test email arrived at `novisor872@gmail.com`.

### Option B: manual setup (no `clasp`)

Copy the six `.gs` files and `appsscript.json` from `google-apps-script/` into the bound Apps Script editor, then follow steps 6–8 above and run `setup()` and `sendTestEmailFromEditor()` from the editor. See [`google-apps-script/README.md`](google-apps-script/README.md) for every detail.

### Delivery status in the app

**Settings → Gmail reminders → Cloud status** reads aggregate delivery counts (`PENDING`, `SENT`, `FAILED`, `CANCELLED`, `EXPIRED`, `UNKNOWN`) from the Apps Script sheet. **Settings → Synchronization** shows queued operations with retry/discard controls.

### Privacy model

| Data | Stored where |
| --- | --- |
| Tasks, notes, descriptions, history, categories | IndexedDB on your device only |
| Reminder id, opaque `taskRef`, UTC fire time, status | `Reminders` sheet in your Google Sheet |
| Shared secret | Apps Script Script Properties + IndexedDB on your device (never in backups or logs) |
| Email contents | Generic HTML + plain text, no task details |

---

## Security notes

- Every request is signed with HMAC-SHA256 over `${ts}.${nonce}.${payload}`; timestamps must be within ±5 minutes and nonces are single-use (cached for 10 minutes on a best-effort basis).
- The public "Anyone" Apps Script deployment is required for browser `fetch`; the HMAC signature is the actual authorization. `doGet` is a read-only liveness probe with no capability.
- Request validation uses strict allow-lists, so task titles/notes/categories are rejected before they can reach the Sheet.
- Error messages are sanitized and the configured secret is redacted from frontend logs and Apps Script audit logs.
- Backups/JSON exports exclude the secret and endpoint; the service worker caches only static app assets (not arbitrary responses).
- **Limitation (by design):** the shared secret lives in IndexedDB on the client. It authenticates requests to your Apps Script, but **it cannot protect against malicious scripts running on the same origin** (XSS or a compromised browser extension). Apps Script's `CacheService` nonce and rate-limit state is best-effort and can be evicted or race under concurrent hits; the script lock serializes sheet mutations and delivery.

---

## Using the app

- **Add a task**: **New task** (sidebar, top bar, dashboard) or the dashboard quick-add field (press Enter). Quick-add creates an Inbox task with no deadline/reminder; use the full dialog to set a deadline and reminders.
- **Reminders**: choose *Before deadline* (multiple offsets) or *Custom time*. Reminders must be in the future to be scheduled; past offsets/custom times are skipped.
- **Complete / delete**: outstanding cloud reminders are cancelled automatically. Reopening a completed task reschedules eligible future reminders.
- **Context menu**: hover a task and use `⋯` for quick actions (complete/reopen, edit, archive, delete). On mobile, the overflow menu is always visible.
- **Sidebar**: click the collapse toggle to switch to a compact icon rail (persisted on this device).
- **Categories**: type a category name in the task dialog or manage labels on the Categories page.
- **Sync status**: the top bar chip shows `Synced`, `N queued`, `N sync failed`, or `Offline`.
- **Backups**: **Settings → Backups** creates snapshots and exports/imports JSON (*Merge*: newer tasks win; *Replace all*: full restore).

---

## Development & testing

```bash
npm run check        # syntax check every browser module, script and sw.js
npm test             # 155 unit + integration tests (Vitest, fake-indexeddb, happy-dom)
npm run test:e2e     # 6 Playwright browser tests (task lifecycle, inbox, offline PWA, visuals)
npx playwright install chromium   # one-time browser download if Playwright asks
npm run icons        # regenerate PWA icons from scripts/generate-icons.mjs
```

The E2E suite intercepts the Apps Script endpoint with a local mock, so **no real emails are ever sent during automated tests**. It also regenerates screenshots in `artifacts/screenshots/` (desktop light/dark, task dialog, mobile light/drawer).

### Project structure

```
index.html                  App shell (theme applied before first paint)
manifest.json, sw.js        PWA manifest and static-asset service worker
scripts/serve.mjs           Zero-dependency static dev server
scripts/clasp-deploy.mjs    Optional Apps Script deployment helper
scripts/generate-icons.mjs  Zero-dependency PWA icon generator
src/app.js                  Navigation shell, counts, routing, startup maintenance
src/database/               IndexedDB wrapper, tasks/settings repositories, backups
src/domain/                 Pure logic: validation, reminder plan/diff, sync queue, queries
src/services/               Task orchestration, reminders, cloud sync, theme
src/components/             Task dialog, task rows + context menu, modal, toasts, icons
src/pages/                  Dashboard, task lists, categories, settings
src/styles/main.css         Complete design system (light/dark, responsive)
google-apps-script/         Apps Script backend, .clasp.json.example, its own README
tests/                      Unit, integration and Playwright E2E suites
```

---

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| Tasks are not saved after reload | Check that site data / IndexedDB is allowed (private modes may block it). |
| Settings says *Authorization required* | Secret mismatch, or the web app isn't deployed with access "Anyone". |
| *Request timestamp is outside the allowed window* | Your system clock is off by more than 5 minutes. |
| Reminders show as `N queued` | Configure the reminder service and check the connection; queued operations sync automatically when online. |
| Status `UNKNOWN` or `EXPIRED` in Cloud status | `UNKNOWN`: an interrupted/ambiguous send was not retried to avoid duplicates; `EXPIRED`: the reminder was over 60 minutes late and was dropped. |
| No reminder emails | Check spam, `REMINDER_EMAIL`, MailApp quota, and that the one-minute `processDueReminders` trigger exists (run `setup()` again). |
| `clasp` says authorization required | Run `npx --yes @google/clasp login` in your own Google account, then re-run `npm run clasp:setup`. |
| Playwright cannot find Chromium | Run `npx playwright install chromium`. |
