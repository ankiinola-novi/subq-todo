/**
 * Offline sync queue semantics (pure).
 *
 * One queue entry per cloud reminder id. When the same reminder changes
 * several times while offline, operations are coalesced:
 *
 *   register -> update  = update
 *   register -> cancel  = cancel   (idempotent no-op if it never arrived)
 *   update   -> cancel  = cancel
 *   cancel   -> anything = cancel  (a cancelled reminder must stay cancelled)
 */

export const OP_RANK = { register: 1, update: 2, cancel: 3 };

export function mergeQueuedOp(existing, incoming) {
  if (!existing) return incoming;
  if (existing.op === 'cancel' || incoming.op === 'cancel') {
    return {
      ...existing,
      op: 'cancel',
      payload: { action: 'cancel', reminderId: incoming.payload?.reminderId || existing.payload?.reminderId },
      updatedAt: incoming.updatedAt ?? existing.updatedAt,
    };
  }
  if ((OP_RANK[incoming.op] ?? 0) >= (OP_RANK[existing.op] ?? 0)) {
    return { ...incoming, id: existing.id, createdAt: existing.createdAt };
  }
  return existing;
}

/**
 * Exponential backoff for transient sync failures, capped at 30 minutes.
 * attempts is the number of failed attempts so far (>= 1).
 */
export function backoffMs(attempts) {
  const base = 30 * 1000;
  const max = 30 * 60 * 1000;
  const n = Math.max(1, Math.min(Number(attempts) || 1, 16));
  return Math.min(max, base * 2 ** (n - 1));
}

/** Jobs that are allowed to be sent again at a given time. */
export function isDue(entry, now = new Date()) {
  if (!entry) return false;
  if (entry.status === 'failed') return false;
  const next = entry.nextAttemptAt ? Date.parse(entry.nextAttemptAt) : 0;
  return !Number.isFinite(next) || next <= now.getTime();
}
