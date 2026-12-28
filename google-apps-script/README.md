# Subq Todo · Google Apps Script reminder backend

This folder is the complete cloud side of Subq Todo. It stores **only reminder
metadata** in a Google Sheet and sends **generic** HTML + plain-text reminder
emails through `MailApp` from the Google account authorized to run the script.
It never receives task titles, descriptions, notes, categories or history.

```
REMINDER_ID | TASK_REF | FIRE_AT_UTC | STATUS | CREATED_AT |
LAST_ATTEMPT_AT | SENT_AT | RETRY_COUNT | LAST_ERROR
```

The browser PWA and Tauri 2 desktop app both keep the full task database in
IndexedDB on your device.

**Recipient:** configured through the secure `REMINDER_EMAIL` Script
Property (never hardcoded in source); when unset, the Apps Script owner's email
is used via `Session.getEffectiveUser()`. Deployment and Google authorization
are performed by you; nothing here claims they succeeded.

---

## 1. What you need

- A Google account to own the Apps Script (reminders are sent via that
  account's MailApp; `REMINDER_EMAIL` can override the recipient).
- Google Chrome/Chromium or Edge for the folder-based backup feature in the
  PWA (optional; everything else works in Firefox/Safari too).
- 10–15 minutes for the one-time setup.
- No billing, no paid services. Apps Script, Sheets and MailApp are free.

---

## 2. Create the Sheet and the script

1. Go to <https://sheets.new> and create a spreadsheet named
   **Subq Todo Reminders** (the name is cosmetic).
2. In the spreadsheet: **Extensions → Apps Script**. This binds the script to
   the Sheet, so it only needs the `spreadsheets.currentonly` scope.
3. Add these six files from this folder:
   - `Code.gs`
   - `Config.gs`
   - `Validation.gs`
   - `Auth.gs`
   - `EmailService.gs`
   - `ReminderService.gs`
4. Open **Project Settings → "Show appsscript.json manifest file"** and replace
   the manifest with `appsscript.json` from this folder.
5. Rename the project to **Subq Todo Reminders**.

### Option: `clasp` (minimizes manual file copying)

`clasp` is not added as a project dependency; the helper uses
`npx --yes @google/clasp` if it is not installed.

1. In Apps Script → **Project Settings**, copy your **Script ID**.
2. Copy `.clasp.json.example` to `.clasp.json` in this folder and replace
   `PASTE_YOUR_APPS_SCRIPT_ID_HERE` with that Script ID (or run with
   `CLASP_SCRIPT_ID=<id> npm run clasp:setup` from the repository root).
   `.clasp.json` and `.clasprc.json` are gitignored.
3. Run `npx --yes @google/clasp login` **yourself** and complete Google's
   interactive browser authorization. This project never asks for, prints or
   stores your Google password or OAuth tokens.
4. From the repository root:
   ```bash
   npm run clasp:setup                                 # clasp push + setup()
   npm run clasp:setup -- --email you@example.com      # also set REMINDER_EMAIL
   npm run clasp:push                                  # push .gs files only
   npm run clasp:email -- --email you@example.com      # only set REMINDER_EMAIL
   ```
   `configureReminderEmail(email)` stores the validated address in Script
   Properties and returns only a masked address; it is exposed for `clasp run`
   and is **not** part of the `doPost` API.
5. If `clasp` reports that you are not logged in, the script stops at the
   authorization step — complete `clasp login` manually and re-run.

---

## 3. Configure Script Properties

In the Apps Script editor: **Project Settings → Script Properties →
Add script property** (or use `npm run clasp:email` after `clasp login`).

| Property | Required | Value |
| --- | --- | --- |
| `SHARED_SECRET` | yes | A long random string, **exactly the same** as in the PWA settings. Generate with `openssl rand -hex 32` (64 hex chars) or `python3 -c "import secrets; print(secrets.token_urlsafe(48))"`. Minimum 16 chars. |
| `REMINDER_EMAIL` | no (defaults to script owner) | Your chosen Gmail address. Defaults to the account owning the script when unset. |
| `SPREADSHEET_ID` | no | Only for standalone scripts. With a bound script (recommended) leave it unset; using it requires the full `spreadsheets` scope. |

**Never commit the secret or paste it into a public repository.** It lives in
two places only: Script Properties (Google) and IndexedDB on your device.

---

## 4. Initialize, authorize, deploy

1. In the editor choose the function **`setup`** and press **Run** (or use
   `npm run clasp:setup`).
   - Authorize the requested scopes when Google asks: *send email*, *Sheets*,
     *manage triggers*. Gmail **read** access is never requested.
   - `setup()` creates the `Reminders` and `Log` sheets, installs the
     one-minute trigger and reports the masked reminder address.
2. Run **`sendTestEmailFromEditor`** once. This triggers the MailApp
   authorization prompt and sends one real test email to `REMINDER_EMAIL`.
   Verify it arrived at your configured recipient before continuing.
3. **Deploy → New deployment → Web app**:
   - Description: `Subq Todo reminders v1`
   - Execute as: **Me**
   - Who has access: **Anyone**

   > **Security note.** "Anyone" is required because a browser `fetch` cannot
   > complete Google's interactive login redirect from the app's origin. The
   > endpoint is therefore reachable, but every request must carry a valid
   > HMAC-SHA256 signature made with `SHARED_SECRET`, a fresh timestamp
   > (±5 minutes) and a single-use nonce. Unsigned requests are rejected before
   > they can touch the sheet or send email. If you prefer "Only myself", the
   > PWA's automatic sync will not work.
4. Copy the **Web app URL** (ends in `/exec`).
5. In the PWA: **Settings → Gmail reminders**, paste the URL and the same
   shared secret, **Save**, then **Check connection**, **Cloud status** and
   **Send test email**.

### Trigger check

In the Apps Script editor: **Triggers** (clock icon) should show
`processDueReminders` · Time-driven · Minutes timer · Every minute.
If it is missing, run `setup()` again or use `installTrigger_()` from the
editor. To stop all reminders, run `removeTrigger_()`.

---

## 5. API (authenticated POST only)

All calls are `POST` with `Content-Type: text/plain;charset=utf-8` (avoids a
CORS preflight).

Envelope:

```json
{
  "v": 1,
  "ts": 1766188800,
  "nonce": "random 16-64 char id",
  "payload": "{\"action\":\"register\",\"reminderId\":\"…\",\"taskRef\":\"…\",\"fireAtUtc\":\"…\"}",
  "sig": "hex HMAC-SHA256 of `${ts}.${nonce}.${payload}`"
}
```

Actions: `register`, `update`, `cancel`, `cancelTask`, `status`, `testEmail`,
`health`. `doGet` is a public liveness probe that returns no data and cannot
send email. `configureReminderEmail(email)` is a deployment helper callable
only through the editor / `clasp run`, never through `doPost`.

Every request is validated (structure, action, ids, UTC timestamps, size,
strict field allow-list), authenticated (HMAC), de-duplicated (nonce cache) and
rate limited (60 requests/minute). Mutating operations and delivery runs share
a `LockService` script lock.

---

## 6. Email template & delivery semantics

### Template

`EmailService.gs` builds a clean, responsive HTML email with inline CSS and a
plain-text fallback for every message (both scheduled reminders and test
emails). All content is generic — no task title, description, notes, category,
`taskRef` or `reminderId` is ever included, because none of that data reaches
Google.

### Statuses

| Status | Meaning |
| --- | --- |
| `PENDING` | Registered, waiting for its UTC fire time |
| `SENDING` | An execution handed the message to `MailApp` |
| `SENT` | Delivery recorded |
| `FAILED` | A quota/throttling failure; will retry after backoff |
| `CANCELLED` | Cancelled by the PWA (completion, deletion, edit) |
| `EXPIRED` | More than `MAX_LATE_MINUTES` (60) past its fire time; never emailed |
| `UNKNOWN` | Interrupted or ambiguous send; **never retried** to prevent duplicates |
| `RETRY_EXHAUSTED` | Quota retries exhausted after `MAX_RETRIES` (5) |

### Duplicate-delivery prevention

- `SENDING` is flushed to the Sheet before `MailApp.sendEmail()`. If an
  execution dies mid-send, stale `SENDING` rows are recovered as `UNKNOWN`
  (terminal) rather than retried, so a possibly-delivered email is never sent
  again.
- Only quota / throttling errors — where `MailApp` clearly refused before
  sending — are retried with backoff 1, 5, 15, 60, 180 minutes (max 5 attempts).
- Any other `MailApp` error marks the row `UNKNOWN` (terminal) to avoid
  ambiguity. Trade-off: a rare ambiguous failure may drop a reminder instead
  of duplicating it.
- The public web app cannot guarantee absolute exactly-once delivery; this
  design favors **no duplicate emails** over unconditional redelivery.

### Other reliability facts

- **Late is bounded.** Google's trigger runs *approximately* every minute and
  can be delayed. Reminders overdue by up to 60 minutes are sent at the next
  successful run; older ones are marked `EXPIRED`.
- **Completion/deletion.** The PWA cancels future reminders when a task is
  completed or deleted. Reopening a completed task reschedules eligible future
  reminders. The backend cannot know a task's state by itself because it never
  stores task content.
- **Timezones.** All timestamps in the Sheet and in API calls are UTC ISO-8601;
  the PWA converts to/from the browser's local timezone for display and input.
- **Quotas & execution limits.** Free Gmail accounts are limited by Google's
  daily MailApp recipient quota (~100/day); rescheduling limits are documented
  by Google and may change. Each delivery run sends at most
  `MAX_SENDS_PER_RUN` (20) emails to stay within Apps Script's execution time
  limit (6 minutes for consumer accounts, 30 for Workspace) and avoid
  throttling. One-minute triggers are approximate and may be delayed or
  throttled by Google.

---

## 7. Security audit summary

| Control | Implementation | Limitation |
| --- | --- | --- |
| Request authentication | HMAC-SHA256 over `ts.nonce.payload`, constant-time comparison | Shared secret must be long and never shared |
| Replay protection | Single-use nonce cached 10 min, timestamp window ±5 min | `CacheService` is best-effort (eviction/races) |
| Rate limiting | 60 signed requests/minute in `CacheService` | Best-effort counter under concurrent hits |
| Authorization | Public "Anyone" web app, no Google login redirect | Endpoint is reachable; HMAC is the only barrier |
| Input validation | Strict allow-lists; task content fields rejected | — |
| Logging | Minimal audit log, secret redacted with `sanitizeError_` | — |
| Secret storage | Script Properties + PWA IndexedDB | Client-side storage cannot resist malicious scripts on the same origin |
| Backups | Exports omit secret and endpoint | — |
| Service worker | Caches only static app assets | — |

---

## 8. Troubleshooting

| Symptom | Fix |
| --- | --- |
| PWA says *Authorization required* | Secret mismatch, or deployment requires Google login. Re-copy the secret; set access to "Anyone". |
| `Request timestamp is outside the allowed window` | Your computer clock is off by more than 5 minutes. |
| `Request was already used` | A retry replayed the same nonce. The PWA generates a new one per request; clear the queue entry if it persists. |
| `The reminder service is not configured` | `SHARED_SECRET` is missing or shorter than 16 characters in Script Properties. |
| `UNKNOWN` rows in the Sheet | An interrupted or ambiguous send was deliberately not retried to avoid duplicate emails. |
| `EXPIRED` rows in the Sheet | The reminder was more than 60 minutes late when processed. |
| No emails despite `SENT` rows | Check Gmail spam, the `REMINDER_EMAIL` property, and Google's MailApp quota. |
| Trigger not running | Triggers page → re-run `setup()`. Apps Script quotas can throttle executions. |
| `The Reminders sheet header does not match` | Delete the sheet (or restore the exact column header from `Config.gs`) and run `setup()` again. |

Test the backend locally without Google with `npm test` (the suite mocks the
Apps Script services and never sends real emails).
