/**
 * Privacy-aware logging.
 *
 * Task titles, descriptions, notes and the reminder secret must never end
 * up in logs. Callers log an error with a scope and the Error object; we
 * keep only the message (truncated) and stack for local debugging.
 */

const MAX_MESSAGE = 300;

export function sanitizeError(error) {
  if (!error) return 'Unknown error';
  const raw = typeof error === 'string' ? error : error.message || String(error);
  return raw.replace(/\s+/g, ' ').slice(0, MAX_MESSAGE);
}

export function logError(scope, error) {
  // eslint-disable-next-line no-console
  console.error(`[${scope}] ${sanitizeError(error)}`);
}

export function logInfo(scope, message) {
  // eslint-disable-next-line no-console
  console.info(`[${scope}] ${String(message).slice(0, MAX_MESSAGE)}`);
}
