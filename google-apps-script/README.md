# Subq Todo · Google Apps Script reminder backend

This folder is the complete cloud side of Subq Todo. It stores **only reminder
metadata** in a Google Sheet and sends **generic** reminder emails through
`MailApp`. It never receives task titles, descriptions, notes or history.

```
Reminder id (random) | opaque task ref | fire time (UTC) | status |
created | last attempt | sent | retry count | minimal error
```

The PWA keeps the full task database in IndexedDB on your laptop.

---

## 1. What you need

- A Google account (the Gmail address that receives reminders).
- Google Chrome/Chromium or Edge for the folder-based backup feature
  (optional; everything else works in Firefox/Safari too).
- 10–15 minutes for the one-time setup.
- No billing, no paid services. Apps Script, Sheets and MailApp are free.
- A laptop that can serve the PWA once (localhost or any static host), or you
  can run it from `http://localhost` while developing.

---

## 2. Create the Sheet and the script

1. Go to <https://sheets.new> and create a spreadsheet named
   **Subq Todo Reminders** (the name is cosmetic).
2. In the spreadsheet: **Extensions → Apps Script**. This binds the script to
   the Sheet, so it only needs the `spreadsheets.currentonly` scope.
3. Delete the default `Code.gs` content and add these files from this folder:
   - `Code.gs`
   - `Config.gs`
   - `Validation.gs`
   - `Auth.gs`
   - `EmailService.gs`
   - `ReminderService.gs`
4. Open **Project Settings → "Show appsscript.json manifest file"** and replace
   the manifest with `appsscript.json` from this folder (or set the equivalent
   options in the UI).
5. Rename the project to **Subq Todo Reminders**.

---

## 3. Configure Script Properties

In the Apps Script editor: **Project Settings → Script Properties →
Add script property**.

| Property | Required | Value |
| --- | --- | --- |
| `SHARED_SECRET` | yes | A long random string, **exactly the same** as in the PWA settings. Generate one with `openssl rand -hex 32` (64 hex chars) or `python3 -c "import secrets; print(secrets.token_urlsafe(48))"`. Minimum 16 chars. |
| `REMINDER_EMAIL` | no | The Gmail address that receives reminders. Defaults to the account that owns the script. |
| `SPREADSHEET_ID` | no | Only for standalone scripts. With a bound script (recommended) leave it unset. Using it requires changing the Sheets scope to the full `spreadsheets` scope. |

**Never commit the secret or paste it into a public repository.** It lives in
two places only: Script Properties (Google) and IndexedDB on your device.

---

## 4. Initialize, authorize, deploy

1. In the editor choose the function **`setup`** and press **Run**.
   - Authorize the requested scopes when Google asks: *send email*, *Sheets*,
     *manage triggers*. Gmail **read** access is never requested.
   - `setup()` creates the `Reminders` and `Log` sheets, installs the
     one-minute trigger and reports the masked reminder address.
2. Run **`sendTestEmailFromEditor`** once. This triggers the MailApp
   authorization prompt and sends one real test email to `REMINDER_EMAIL`.
   Check that it arrived before continuing.
3. **Deploy → New deployment → Web app**:
   - Description: `Subq Todo reminders v1`
   - Execute as: **Me**
   - Who has access: **Anyone**

   > **Security note.** "Anyone" is required because a browser `fetch` cannot
   > complete Google's interactive login redirect from the app's origin. The
   > endpoint is therefore reachable, but every request must carry a valid
   > HMAC-SHA256 signature made with `SHARED_SECRET`, a fresh timestamp
   > (±5 minutes) and a single-use nonce. Unsigned requests are rejected before
   > they can touch the sheet or send email. If you prefer "Only myself", you
   > can still use the endpoint manually, but the PWA's automatic sync will
   > not work.
4. Copy the **Web app URL** (ends in `/exec`).
5. In the PWA: **Settings → Gmail reminders**, paste the URL and the same
   shared secret, **Save**, then **Check connection** and **Send test email**.

### Trigger check

In the Apps Script editor: **Triggers** (clock icon) should show
`processDueReminders` · Time-driven · Minutes timer · Every minute.
If it is missing, run `setup()` again or use `installTrigger_()` from the
editor. To stop all reminders, run `removeTrigger_()`.

---

## 5. API (authenticated POST only)

All calls are `POST` with `Content-Type: text/plain` (avoids a CORS preflight).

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
send email.

Every request is validated (structure, action, ids, UTC timestamps, size),
authenticated (HMAC), de-duplicated (nonce cache) and rate limited
(60 requests/minute). Mutating operations and delivery runs share a
`LockService` script lock.

---

## 6. Reliability semantics

- **At-least-once, not exactly-once.** The reminder is marked `SENDING`,
  flushed, the email is handed to Google, then marked `SENT`. If the execution
  dies between the send and the record, the row is recovered as `FAILED`
  ("delivery unknown") and may be retried after backoff. A duplicate email is
  possible in that rare case. The app never claims exactly-once delivery.
- **Late is normal.** Google's trigger runs *approximately* every minute and
  can be delayed. Overdue reminders are sent at the next successful run.
- **Retries.** Transient failures retry with backoff 1, 5, 15, 60, 180 minutes,
  up to 5 attempts. Quota errors stop the run and keep the rest pending.
- **Completion/deletion.** The PWA cancels future reminders when a task is
  completed or deleted. The backend cannot know a task's state by itself
  because it never stores task content.
- **Quotas.** Free Gmail accounts are limited by Google's daily MailApp
  recipient quota (currently ~100/day). Rescheduling limits are documented by
  Google and may change.

---

## 7. Troubleshooting

| Symptom | Fix |
| --- | --- |
| PWA says *Authorization required* | Secret mismatch, or the deployment requires Google login. Re-copy the secret; set access to "Anyone". |
| `Request timestamp is outside the allowed window` | Your computer clock is off by more than 5 minutes. |
| `Request was already used` | A retry replayed the same nonce. The PWA generates a new one per request; clear the queue entry if it persists. |
| `The reminder service is not configured` | `SHARED_SECRET` is missing or shorter than 16 characters in Script Properties. |
| No emails despite `SENT` rows | Check Gmail spam, the `REMINDER_EMAIL` property, and Google's MailApp quota. |
| Trigger not running | Triggers page → re-run `setup()`. Apps Script quotas can throttle executions. |
| `The Reminders sheet header does not match` | Delete the sheet (or restore the exact column header from `Config.gs`) and run `setup()` again. |

Test the backend locally without Google with `npm test` (the suite mocks the
Apps Script services).
