/**
 * Email delivery through MailApp (send-only; the Gmail inbox is never read).
 *
 * Every message includes both a clean HTML body and a plain-text fallback.
 * Messages are intentionally generic: no task title, description, notes,
 * category, task reference or reminder id is ever included.
 */

function buildReminderEmail_() {
  var subject = CONFIG.EMAIL_SUBJECT;
  var text =
    'Task Reminder\n\n' +
    'One of your scheduled tasks is approaching its deadline. ' +
    'Open your To-Do Manager to view your tasks.\n\n' +
    'This reminder was scheduled by you in Subq Todo. ' +
    'It intentionally contains no task details.\n';
  var html =
    '<!doctype html>' +
    '<html lang="en"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    '</head>' +
    '<body style="margin:0;padding:24px 12px;background:#f4f4f7;font-family:-apple-system,BlinkMacSystemFont,\'Segoe UI\',Roboto,Helvetica,Arial,sans-serif;color:#1b1c22;">' +
    '<table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="max-width:520px;margin:0 auto;background:#ffffff;border:1px solid #e5e5ed;border-radius:16px;overflow:hidden;">' +
    '<tr><td style="padding:28px 32px 0;">' +
    '<div style="display:inline-flex;align-items:center;gap:10px;">' +
    '<span style="display:inline-block;width:32px;height:32px;line-height:32px;text-align:center;border-radius:9px;background:#7c5cff;color:#ffffff;font-weight:700;font-size:17px;">&#10003;</span>' +
    '<span style="font-size:15px;font-weight:650;letter-spacing:-0.01em;color:#1b1c22;">Subq Todo</span>' +
    '</div>' +
    '</td></tr>' +
    '<tr><td style="padding:24px 32px 8px;">' +
    '<h1 style="margin:0;font-size:22px;line-height:1.3;letter-spacing:-0.02em;color:#1b1c22;">Time to check your tasks</h1>' +
    '</td></tr>' +
    '<tr><td style="padding:0 32px 24px;">' +
    '<p style="margin:0 0 14px;font-size:15px;line-height:1.6;color:#4b4e5c;">One of your scheduled tasks is approaching its deadline. Open your To-Do Manager to see what needs your attention.</p>' +
    '<p style="margin:0;font-size:13px;line-height:1.6;color:#787c8c;">This reminder was scheduled by you in Subq Todo. It intentionally contains no task details.</p>' +
    '</td></tr>' +
    '<tr><td style="padding:16px 32px;border-top:1px solid #eeeeF4;background:#fafafd;font-size:12px;color:#8b8f9e;">' +
    'Delivered by your private Google Apps Script reminder service.' +
    '</td></tr>' +
    '</table>' +
    '</body></html>';
  return { subject: subject, body: text, htmlBody: html };
}

function sendReminderEmail_() {
  var message = buildReminderEmail_();
  MailApp.sendEmail({
    to: getReminderEmail_(),
    subject: message.subject,
    body: message.body,
    htmlBody: message.htmlBody,
    name: 'Subq Todo',
  });
}

function sendTestEmail_() {
  var to = getReminderEmail_();
  var sentAt = new Date().toISOString();
  var text =
    'This is a test reminder from Subq Todo.\n\n' +
    'If you received this, MailApp is authorized and scheduled reminders will be able to email you.\n\n' +
    'Sent at ' + sentAt + ' (UTC).';
  var html =
    '<!doctype html>' +
    '<html lang="en"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    '</head>' +
    '<body style="margin:0;padding:24px 12px;background:#f4f4f7;font-family:-apple-system,BlinkMacSystemFont,\'Segoe UI\',Roboto,Helvetica,Arial,sans-serif;color:#1b1c22;">' +
    '<table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="max-width:520px;margin:0 auto;background:#ffffff;border:1px solid #e5e5ed;border-radius:16px;overflow:hidden;">' +
    '<tr><td style="padding:28px 32px 0;">' +
    '<span style="display:inline-block;width:32px;height:32px;line-height:32px;text-align:center;border-radius:9px;background:#7c5cff;color:#ffffff;font-weight:700;font-size:17px;">&#10003;</span>' +
    '</td></tr>' +
    '<tr><td style="padding:20px 32px 8px;">' +
    '<h1 style="margin:0;font-size:22px;line-height:1.3;letter-spacing:-0.02em;color:#1b1c22;">Your reminders are ready</h1>' +
    '</td></tr>' +
    '<tr><td style="padding:0 32px 24px;">' +
    '<p style="margin:0 0 14px;font-size:15px;line-height:1.6;color:#4b4e5c;">This is a test email from Subq Todo. If you received it, MailApp is authorized and your scheduled reminders can reach this inbox.</p>' +
    '<p style="margin:0;font-size:13px;line-height:1.6;color:#787c8c;">Sent at ' + sentAt + ' (UTC). No task details are ever included in reminder emails.</p>' +
    '</td></tr>' +
    '</table>' +
    '</body></html>';
  MailApp.sendEmail({
    to: to,
    subject: 'Subq Todo test reminder',
    body: text,
    htmlBody: html,
    name: 'Subq Todo',
  });
  return { sentTo: maskEmail_(to), sentAt: sentAt, provider: 'MailApp' };
}

function maskEmail_(email) {
  var text = String(email || '');
  var at = text.indexOf('@');
  if (at < 1) return 'configured address';
  var local = text.slice(0, at);
  return local.slice(0, Math.min(2, local.length)) + '***' + text.slice(at);
}

/**
 * Authenticated deployment helper (only callable from the Apps Script editor
 * or `clasp run`, never through the public doPost API). Stores the recipient
 * in Script Properties; it is not hardcoded in source.
 */
function configureReminderEmail(email) {
  var clean = String(email || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean) || clean.length > 254) {
    throw new AppError_('VALIDATION', 'Enter a valid email address.', false);
  }
  PropertiesService.getScriptProperties().setProperty('REMINDER_EMAIL', clean);
  return { configured: true, reminderEmail: maskEmail_(clean), source: 'Script Properties' };
}
