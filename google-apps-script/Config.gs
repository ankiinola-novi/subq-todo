/**
 * Configuration for the Subq Todo reminder backend.
 *
 * Nothing secret lives in this file. Values that are sensitive or vary per
 * deployment are read from Script Properties:
 *   SHARED_SECRET  - required, 16+ chars, must match the frontend settings
 *   REMINDER_EMAIL - optional; defaults to the Google account owning the script
 *   SPREADSHEET_ID - optional; only for standalone scripts (bound sheets work)
 */

var CONFIG = {
  VERSION: '1.0.0',
  REMINDERS_SHEET: 'Reminders',
  LOG_SHEET: 'Log',

  // Only reminder metadata ever reaches Google. Never add task titles here.
  COLUMNS: [
    'REMINDER_ID',
    'TASK_REF',
    'FIRE_AT_UTC',
    'STATUS',
    'CREATED_AT',
    'LAST_ATTEMPT_AT',
    'SENT_AT',
    'RETRY_COUNT',
    'LAST_ERROR',
  ],

  STATUS: {
    PENDING: 'PENDING',
    SENDING: 'SENDING',
    SENT: 'SENT',
    FAILED: 'FAILED',
    CANCELLED: 'CANCELLED',
    EXPIRED: 'EXPIRED',
    UNKNOWN: 'UNKNOWN',
    RETRY_EXHAUSTED: 'RETRY_EXHAUSTED',
  },

  ACTIONS: ['register', 'update', 'cancel', 'cancelTask', 'status', 'testEmail', 'health'],

  MAX_RETRIES: 5,
  RETRY_BACKOFF_MINUTES: [1, 5, 15, 60, 180],
  MAX_SENDS_PER_RUN: 20,
  SENDING_STALE_MINUTES: 10,
  // Reminders more than an hour overdue are dropped instead of delivering
  // a stale, confusing email days after the fact.
  MAX_LATE_MINUTES: 60,
  MAX_EMAILS_PER_DAY_NOTE: 'Free Gmail accounts have a daily MailApp recipient quota (100/day).',

  CLOCK_SKEW_SECONDS: 300,
  MAX_BODY_BYTES: 12000,
  MAX_NONCE_LENGTH: 64,
  MIN_SECRET_LENGTH: 16,
  NONCE_CACHE_SECONDS: 600,
  RATE_LIMIT_PER_MINUTE: 60,
  MAX_ERROR_LENGTH: 200,

  EMAIL_SUBJECT: 'Task Reminder',
  EMAIL_BODY:
    'One of your scheduled tasks is approaching its deadline. Open your To-Do Manager to view your tasks.\n\n' +
    'This reminder was scheduled by you in Subq Todo. It intentionally contains no task details.',
};

function getScriptProperty_(name) {
  return PropertiesService.getScriptProperties().getProperty(name);
}

function getSharedSecret_() {
  var secret = getScriptProperty_('SHARED_SECRET');
  if (!secret || secret.length < CONFIG.MIN_SECRET_LENGTH) {
    throw new AppError_('CONFIG', 'The reminder service is not configured (SHARED_SECRET missing or too short).', false);
  }
  return secret;
}

function getReminderEmail_() {
  var configured = getScriptProperty_('REMINDER_EMAIL');
  if (configured) return configured;
  return Session.getEffectiveUser().getEmail();
}

/** Truncate and flatten errors before they touch the sheet or the wire. */
function sanitizeError_(error) {
  var message = '';
  if (error && error.message) message = String(error.message);
  else if (error) message = String(error);
  message = message.replace(/\s+/g, ' ');
  // Never leak a secret even if a library error embeds request data.
  var secret = null;
  try {
    secret = getScriptProperty_('SHARED_SECRET');
  } catch (ignored) {
    secret = null;
  }
  if (secret) message = message.split(secret).join('[redacted]');
  return message.slice(0, CONFIG.MAX_ERROR_LENGTH);
}
