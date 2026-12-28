/**
 * Privacy-aware logging.
 *
 * Task titles, descriptions, notes and the reminder secret must never end
 * up in logs. Callers log an error with a scope and the Error object; we
 * keep only the message (truncated) and redact any configured secret.
 */

const MAX_MESSAGE = 300;
let redactedSecret = '';

/** Prevent a configured secret from ever appearing in console output. */
export function setRedactedSecret(secret) {
  redactedSecret = typeof secret === 'string' && secret.length >= 6 ? secret : '';
}

function redact(text) {
  let clean = text.replace(/\s+/g, ' ').slice(0, MAX_MESSAGE);
  if (redactedSecret) clean = clean.split(redactedSecret).join('[redacted]');
  return clean;
}

export function sanitizeError(error) {
  if (!error) return 'Unknown error';
  const raw = typeof error === 'string' ? error : error.message || String(error);
  return redact(String(raw));
}

export function logError(scope, error) {
  // eslint-disable-next-line no-console
  console.error(`[${scope}] ${sanitizeError(error)}`);
}

export function logInfo(scope, message) {
  // eslint-disable-next-line no-console
  console.info(`[${scope}] ${redact(String(message))}`);
}
