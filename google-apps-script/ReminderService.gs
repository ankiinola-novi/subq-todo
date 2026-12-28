/**
 * Reminder storage (Google Sheets) and the scheduled delivery loop.
 *
 * Metadata only: reminder id, opaque task ref, UTC fire time, status and
 * timestamps. Task titles, descriptions and notes never reach this file.
 */

function getSpreadsheet_() {
  var id = getScriptProperty_('SPREADSHEET_ID');
  if (id) return SpreadsheetApp.openById(id);
  var active = SpreadsheetApp.getActiveSpreadsheet();
  if (!active) {
    throw new AppError_('CONFIG', 'No spreadsheet available. Bind the script to a Sheet or set SPREADSHEET_ID.', false);
  }
  return active;
}

function getReminderSheet_() {
  var spreadsheet = getSpreadsheet_();
  var sheet = spreadsheet.getSheetByName(CONFIG.REMINDERS_SHEET);
  if (!sheet) sheet = spreadsheet.insertSheet(CONFIG.REMINDERS_SHEET);
  ensureHeader_(sheet);
  return sheet;
}

function ensureHeader_(sheet) {
  var lastRow = sheet.getLastRow();
  if (lastRow === 0) {
    sheet.getRange(1, 1, 1, CONFIG.COLUMNS.length).setValues([CONFIG.COLUMNS]);
    sheet.setFrozenRows(1);
    return;
  }
  var existing = sheet.getRange(1, 1, 1, CONFIG.COLUMNS.length).getValues()[0];
  if (existing.join('|') !== CONFIG.COLUMNS.join('|')) {
    throw new AppError_('CONFIG', 'The Reminders sheet header does not match this version. Migrate or recreate it.', false);
  }
}

function rowToRecord_(row, rowNumber) {
  return {
    rowNumber: rowNumber,
    reminderId: String(row[0] || ''),
    taskRef: String(row[1] || ''),
    fireAtUtc: String(row[2] || ''),
    status: String(row[3] || '').toUpperCase(),
    createdAt: String(row[4] || ''),
    lastAttemptAt: String(row[5] || ''),
    sentAt: String(row[6] || ''),
    retryCount: Number(row[7] || 0),
    lastError: String(row[8] || ''),
  };
}

function recordToRow_(record) {
  return [
    record.reminderId,
    record.taskRef,
    record.fireAtUtc,
    record.status,
    record.createdAt || '',
    record.lastAttemptAt || '',
    record.sentAt || '',
    record.retryCount || 0,
    String(record.lastError || '').slice(0, CONFIG.MAX_ERROR_LENGTH),
  ];
}

function readReminderRows_() {
  var sheet = getReminderSheet_();
  var lastRow = sheet.getLastRow();
  if (lastRow < 2) return [];
  var values = sheet.getRange(2, 1, lastRow - 1, CONFIG.COLUMNS.length).getValues();
  var records = [];
  for (var i = 0; i < values.length; i += 1) {
    var record = rowToRecord_(values[i], i + 2);
    if (record.reminderId) records.push(record);
  }
  return records;
}

function writeRecord_(record) {
  getReminderSheet_()
    .getRange(record.rowNumber, 1, 1, CONFIG.COLUMNS.length)
    .setValues([recordToRow_(record)]);
}

function appendRecord_(record) {
  getReminderSheet_().appendRow(recordToRow_(record));
}

function findByReminderId_(rows, reminderId) {
  for (var i = 0; i < rows.length; i += 1) {
    if (rows[i].reminderId === reminderId) return rows[i];
  }
  return null;
}

function withScriptLock_(callback) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) {
    throw new AppError_('BUSY', 'The reminder service is busy. Please retry.', true);
  }
  try {
    return callback();
  } finally {
    lock.releaseLock();
  }
}

/* ------------------------------------------------------------------ */
/* Web-app operations                                                  */
/* ------------------------------------------------------------------ */

function registerReminder_(params) {
  return withScriptLock_(function () {
    var rows = readReminderRows_();
    var existing = findByReminderId_(rows, params.reminderId);
    if (existing) {
      if (existing.taskRef !== params.taskRef) {
        throw new AppError_('CONFLICT', 'reminderId already belongs to another task.', false);
      }
      if (existing.status === CONFIG.STATUS.SENT || existing.status === CONFIG.STATUS.CANCELLED) {
        return { reminderId: existing.reminderId, status: existing.status, fireAtUtc: existing.fireAtUtc, duplicate: true };
      }
      if (existing.fireAtUtc === params.fireAtUtc && existing.status === CONFIG.STATUS.PENDING) {
        return { reminderId: existing.reminderId, status: existing.status, fireAtUtc: existing.fireAtUtc, duplicate: true };
      }
      existing.fireAtUtc = params.fireAtUtc;
      existing.status = CONFIG.STATUS.PENDING;
      existing.retryCount = 0;
      existing.lastError = '';
      writeRecord_(existing);
      logEvent_('register-update', existing.reminderId, existing.status, '');
      return { reminderId: existing.reminderId, status: existing.status, fireAtUtc: existing.fireAtUtc, duplicate: true };
    }

    var record = {
      reminderId: params.reminderId,
      taskRef: params.taskRef,
      fireAtUtc: params.fireAtUtc,
      status: CONFIG.STATUS.PENDING,
      createdAt: new Date().toISOString(),
      lastAttemptAt: '',
      sentAt: '',
      retryCount: 0,
      lastError: '',
    };
    appendRecord_(record);
    logEvent_('register', record.reminderId, record.status, '');
    return { reminderId: record.reminderId, status: record.status, fireAtUtc: record.fireAtUtc, duplicate: false };
  });
}

function updateReminder_(params) {
  return withScriptLock_(function () {
    var rows = readReminderRows_();
    var existing = findByReminderId_(rows, params.reminderId);
    if (!existing) throw new AppError_('NOT_FOUND', 'Reminder was not found.', false);
    if (existing.status === CONFIG.STATUS.SENT || existing.status === CONFIG.STATUS.CANCELLED) {
      return { reminderId: existing.reminderId, status: existing.status, fireAtUtc: existing.fireAtUtc, ignored: true };
    }
    if (existing.fireAtUtc !== params.fireAtUtc) {
      existing.fireAtUtc = params.fireAtUtc;
      existing.status = CONFIG.STATUS.PENDING;
      existing.retryCount = 0;
      existing.lastError = '';
      writeRecord_(existing);
      logEvent_('update', existing.reminderId, existing.status, '');
    }
    return { reminderId: existing.reminderId, status: existing.status, fireAtUtc: existing.fireAtUtc };
  });
}

function cancelReminder_(params) {
  return withScriptLock_(function () {
    var rows = readReminderRows_();
    var existing = findByReminderId_(rows, params.reminderId);
    if (!existing) {
      return { reminderId: params.reminderId, status: CONFIG.STATUS.CANCELLED, notFound: true };
    }
    if (existing.status === CONFIG.STATUS.SENT) {
      return { reminderId: existing.reminderId, status: existing.status, fireAtUtc: existing.fireAtUtc, alreadySent: true };
    }
    if (existing.status !== CONFIG.STATUS.CANCELLED) {
      existing.status = CONFIG.STATUS.CANCELLED;
      writeRecord_(existing);
      logEvent_('cancel', existing.reminderId, existing.status, '');
    }
    return { reminderId: existing.reminderId, status: existing.status, fireAtUtc: existing.fireAtUtc };
  });
}

function cancelTaskReminders_(params) {
  return withScriptLock_(function () {
    var rows = readReminderRows_();
    var cancelled = 0;
    for (var i = 0; i < rows.length; i += 1) {
      var record = rows[i];
      if (record.taskRef !== params.taskRef) continue;
      if (record.status === CONFIG.STATUS.SENT || record.status === CONFIG.STATUS.CANCELLED) continue;
      record.status = CONFIG.STATUS.CANCELLED;
      writeRecord_(record);
      cancelled += 1;
    }
    logEvent_('cancel-task', '', '', cancelled + ' reminder(s) cancelled');
    return { taskRef: params.taskRef, cancelled: cancelled };
  });
}

function getReminderStatus_(params) {
  var rows = readReminderRows_();
  if (params.taskRef) {
    rows = rows.filter(function (record) {
      return record.taskRef === params.taskRef;
    });
  }
  var counts = {
    PENDING: 0,
    SENDING: 0,
    SENT: 0,
    FAILED: 0,
    CANCELLED: 0,
    EXPIRED: 0,
    UNKNOWN: 0,
    RETRY_EXHAUSTED: 0,
  };
  for (var i = 0; i < rows.length; i += 1) {
    if (counts[rows[i].status] !== undefined) counts[rows[i].status] += 1;
  }
  var upcoming = rows
    .filter(function (record) {
      return record.status === CONFIG.STATUS.PENDING || record.status === CONFIG.STATUS.FAILED;
    })
    .sort(function (a, b) {
      return String(a.fireAtUtc).localeCompare(String(b.fireAtUtc));
    })
    .slice(0, 5)
    .map(function (record) {
      return { reminderId: record.reminderId, status: record.status, fireAtUtc: record.fireAtUtc };
    });
  return { total: rows.length, counts: counts, upcoming: upcoming, serverTime: new Date().toISOString() };
}

/* ------------------------------------------------------------------ */
/* Scheduled delivery                                                  */
/* ------------------------------------------------------------------ */

function processDueReminders() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) {
    logEvent_('process-skip', '', '', 'another execution holds the lock');
    return { skipped: true, reason: 'locked' };
  }
  try {
    var nowMs = Date.now();
    var records = readReminderRows_();
    recoverStaleSending_(records, nowMs);
    expireOldReminders_(records, nowMs);

    var sent = 0;
    var failed = 0;
    for (var i = 0; i < records.length; i += 1) {
      if (sent >= CONFIG.MAX_SENDS_PER_RUN) break;
      var record = records[i];
      if (!isEligible_(record, nowMs)) continue;

      record.status = CONFIG.STATUS.SENDING;
      record.lastAttemptAt = new Date().toISOString();
      writeRecord_(record);
      SpreadsheetApp.flush();

      try {
        sendReminderEmail_();
      } catch (error) {
        var safeToRetry = isSafeToRetrySendError_(error);
        var attempts = record.retryCount + 1;
        record.retryCount = attempts;
        record.lastError = sanitizeError_(error);
        if (safeToRetry && attempts < CONFIG.MAX_RETRIES) {
          record.status = CONFIG.STATUS.FAILED;
          logEvent_('send-failed', record.reminderId, record.status, record.lastError);
        } else if (safeToRetry) {
          record.status = CONFIG.STATUS.RETRY_EXHAUSTED;
          logEvent_('send-exhausted', record.reminderId, record.status, record.lastError);
        } else {
          // MailApp may have accepted the message before throwing. Never retry
          // an ambiguous failure, because that could send a duplicate email.
          record.status = CONFIG.STATUS.UNKNOWN;
          record.lastError = record.lastError + ' (delivery uncertain; not retried to avoid duplicates)';
          logEvent_('send-unknown', record.reminderId, record.status, record.lastError);
        }
        writeRecord_(record);
        failed += 1;
        if (isQuotaError_(error)) {
          logEvent_('quota-stop', '', '', 'Email quota reached; stopping this run');
          break;
        }
        continue;
      }

      record.status = CONFIG.STATUS.SENT;
      record.sentAt = new Date().toISOString();
      record.lastError = '';
      writeRecord_(record);
      sent += 1;
      logEvent_('sent', record.reminderId, record.status, '');
    }
    return { sent: sent, failed: failed };
  } finally {
    lock.releaseLock();
  }
}

function isEligible_(record, nowMs) {
  var terminal = [
    CONFIG.STATUS.SENT,
    CONFIG.STATUS.CANCELLED,
    CONFIG.STATUS.SENDING,
    CONFIG.STATUS.EXPIRED,
    CONFIG.STATUS.UNKNOWN,
    CONFIG.STATUS.RETRY_EXHAUSTED,
  ];
  if (terminal.indexOf(record.status) !== -1) return false;
  var fireMs = Date.parse(record.fireAtUtc);
  if (!isFinite(fireMs)) return false;
  if (fireMs > nowMs) return false; // future reminders wait
  if (nowMs - fireMs > CONFIG.MAX_LATE_MINUTES * 60000) return false;
  if (record.status === CONFIG.STATUS.FAILED) {
    if (record.retryCount >= CONFIG.MAX_RETRIES) return false;
    var attemptIndex = Math.max(0, record.retryCount - 1);
    var backoff = CONFIG.RETRY_BACKOFF_MINUTES[Math.min(attemptIndex, CONFIG.RETRY_BACKOFF_MINUTES.length - 1)];
    if (!isFinite(backoff)) backoff = 1;
    var lastAttempt = record.lastAttemptAt ? Date.parse(record.lastAttemptAt) : 0;
    if (lastAttempt && nowMs < lastAttempt + backoff * 60000) return false;
  }
  return true;
}

/** Drop reminders that became too stale to be useful instead of emailing late. */
function expireOldReminders_(records, nowMs) {
  for (var i = 0; i < records.length; i += 1) {
    var record = records[i];
    if (record.status !== CONFIG.STATUS.PENDING && record.status !== CONFIG.STATUS.FAILED) continue;
    var fireMs = Date.parse(record.fireAtUtc);
    if (!isFinite(fireMs) || nowMs - fireMs <= CONFIG.MAX_LATE_MINUTES * 60000) continue;
    record.status = CONFIG.STATUS.EXPIRED;
    record.lastError = 'Reminder expired before delivery (too far past its fire time)';
    writeRecord_(record);
    logEvent_('expired', record.reminderId, record.status, record.lastError);
  }
}

/**
 * A SENDING row older than the stale window means the execution died between
 * marking and recording. Delivery is uncertain; mark it UNKNOWN and do not
 * retry, so a possibly-delivered email is never duplicated.
 */
function recoverStaleSending_(records, nowMs) {
  for (var i = 0; i < records.length; i += 1) {
    var record = records[i];
    if (record.status !== CONFIG.STATUS.SENDING) continue;
    var lastAttempt = record.lastAttemptAt ? Date.parse(record.lastAttemptAt) : 0;
    if (lastAttempt && nowMs - lastAttempt < CONFIG.SENDING_STALE_MINUTES * 60000) continue;
    record.status = CONFIG.STATUS.UNKNOWN;
    record.lastError = 'Interrupted while sending; delivery unknown (not retried to avoid duplicates)';
    writeRecord_(record);
    logEvent_('recover-stale-sending', record.reminderId, record.status, record.lastError);
  }
}

function isQuotaError_(error) {
  var message = String((error && error.message) || error || '');
  return /quota|too many times|limit exceeded|service invoked too many/i.test(message);
}

/** Only quota/throttling failures are guaranteed not to have sent a message. */
function isSafeToRetrySendError_(error) {
  return isQuotaError_(error) || /rate.?limit|temporarily unavailable/i.test(String((error && error.message) || error || ''));
}

/* ------------------------------------------------------------------ */
/* Minimal audit log (no task content)                                 */
/* ------------------------------------------------------------------ */

function logEvent_(event, reminderId, status, error) {
  try {
    var spreadsheet = getSpreadsheet_();
    var sheet = spreadsheet.getSheetByName(CONFIG.LOG_SHEET);
    if (!sheet) sheet = spreadsheet.insertSheet(CONFIG.LOG_SHEET);
    if (sheet.getLastRow() === 0) {
      sheet.appendRow(['TIMESTAMP', 'EVENT', 'REMINDER_ID', 'STATUS', 'ERROR']);
    }
    sheet.appendRow([
      new Date().toISOString(),
      String(event || ''),
      String(reminderId || ''),
      String(status || ''),
      String(error || '').slice(0, CONFIG.MAX_ERROR_LENGTH),
    ]);
    if (sheet.getLastRow() > 2000) sheet.deleteRows(2, 500);
  } catch (ignored) {
    // Logging must never break reminder delivery.
  }
}

/* ------------------------------------------------------------------ */
/* One-time setup helpers                                              */
/* ------------------------------------------------------------------ */

function setup() {
  var sheet = getReminderSheet_();
  var spreadsheet = getSpreadsheet_();
  if (!spreadsheet.getSheetByName(CONFIG.LOG_SHEET)) {
    var log = spreadsheet.insertSheet(CONFIG.LOG_SHEET);
    log.appendRow(['TIMESTAMP', 'EVENT', 'REMINDER_ID', 'STATUS', 'ERROR']);
  }
  var trigger = installTrigger_();
  var secret = getScriptProperty_('SHARED_SECRET');
  return {
    version: CONFIG.VERSION,
    sheet: sheet.getName(),
    trigger: trigger,
    secretConfigured: !!(secret && secret.length >= CONFIG.MIN_SECRET_LENGTH),
    reminderEmail: maskEmail_(getReminderEmail_()),
    timeZone: Session.getScriptTimeZone ? Session.getScriptTimeZone() : 'unknown',
  };
}

function installTrigger_() {
  var triggers = ScriptApp.getProjectTriggers();
  for (var i = 0; i < triggers.length; i += 1) {
    if (triggers[i].getHandlerFunction() === 'processDueReminders') return 'exists';
  }
  ScriptApp.newTrigger('processDueReminders').timeBased().everyMinutes(1).create();
  return 'created';
}

function removeTrigger_() {
  var triggers = ScriptApp.getProjectTriggers();
  var removed = 0;
  for (var i = 0; i < triggers.length; i += 1) {
    if (triggers[i].getHandlerFunction() === 'processDueReminders') {
      ScriptApp.deleteTrigger(triggers[i]);
      removed += 1;
    }
  }
  return removed;
}

/** Run once from the editor to trigger the MailApp authorization prompt. */
function sendTestEmailFromEditor() {
  return sendTestEmail_();
}
