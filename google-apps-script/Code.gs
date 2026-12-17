/**
 * Subq Todo reminder backend - entry points.
 *
 * doPost: authenticated JSON API used by the PWA.
 * doGet:  public liveness probe; returns no data and cannot send email.
 *
 * Deploy as a web app: execute as the owner, access "Anyone" (the request
 * HMAC is the actual authorization - see Auth.gs and README.md).
 */

function AppError_(code, message, retryable) {
  this.name = 'AppError';
  this.code = code || 'ERROR';
  this.message = message || 'Request failed.';
  this.publicMessage = this.message;
  this.retryable = Boolean(retryable);
  if (Error.captureStackTrace) Error.captureStackTrace(this, AppError_);
}
AppError_.prototype = Object.create(Error.prototype);
AppError_.prototype.constructor = AppError_;

function doPost(e) {
  try {
    var envelope = parseRequestBody_(e);
    verifyRequestAuth_(envelope);
    var request = parseAction_(envelope);
    var data = handleAction_(request.action, request.params);
    return jsonOutput_({ ok: true, data: data });
  } catch (error) {
    return jsonOutput_(errorResponse_(error));
  }
}

function doGet() {
  return jsonOutput_({
    ok: true,
    data: { service: 'subq-todo-reminders', status: 'up', time: new Date().toISOString() },
  });
}

function handleAction_(action, params) {
  switch (action) {
    case 'health':
      return { status: 'ok', service: 'subq-todo-reminders', version: CONFIG.VERSION, serverTime: new Date().toISOString() };
    case 'register':
      return registerReminder_(params);
    case 'update':
      return updateReminder_(params);
    case 'cancel':
      return cancelReminder_(params);
    case 'cancelTask':
      return cancelTaskReminders_(params);
    case 'status':
      return getReminderStatus_(params);
    case 'testEmail':
      return sendTestEmail_();
    default:
      throw new AppError_('VALIDATION', 'Unknown action.', false);
  }
}

function jsonOutput_(value) {
  return ContentService.createTextOutput(JSON.stringify(value)).setMimeType(ContentService.MimeType.JSON);
}

function errorResponse_(error) {
  var code = 'INTERNAL';
  var message = 'Unexpected server error.';
  var retryable = true;
  if (error && error.name === 'AppError' && error.code) {
    code = error.code;
    message = error.publicMessage || error.message || 'Request failed.';
    retryable = Boolean(error.retryable);
  }
  try {
    logEvent_('request-error', '', '', sanitizeError_(error));
  } catch (ignored) {
    // Never mask the original error with a logging error.
  }
  return { ok: false, error: { code: String(code).toLowerCase(), message: message, retryable: retryable } };
}
