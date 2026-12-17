/**
 * Email delivery through MailApp (send-only; the Gmail inbox is never read).
 * Messages are intentionally generic and contain no task information.
 */

function sendReminderEmail_() {
  MailApp.sendEmail({
    to: getReminderEmail_(),
    subject: CONFIG.EMAIL_SUBJECT,
    body: CONFIG.EMAIL_BODY,
    name: 'Subq Todo',
  });
}

function sendTestEmail_() {
  var to = getReminderEmail_();
  var sentAt = new Date().toISOString();
  MailApp.sendEmail({
    to: to,
    subject: 'Subq Todo test reminder',
    body:
      'This is a test reminder from Subq Todo.\n\n' +
      'If you received this, MailApp is authorized and scheduled reminders will be able to email you.\n\n' +
      'Sent at ' + sentAt + ' (UTC).',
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
