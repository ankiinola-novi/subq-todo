/**
 * Reminder planning (pure).
 *
 * A reminder has a stable identity key:
 *   - offset reminders: "offset:<minutesBeforeDeadline>"
 *   - custom reminder: "custom:<fireAtIso>"
 *
 * The key is what makes reconciliation idempotent: editing a task title does
 * not touch reminders, while moving a deadline updates the fire time of the
 * same reminder instead of creating a duplicate.
 */

export const MAX_OFFSET_MINUTES = 525600; // one year

export const REMINDER_PRESETS = [
  { minutes: 1440, label: '1 day before' },
  { minutes: 180, label: '3 hours before' },
  { minutes: 60, label: '1 hour before' },
  { minutes: 30, label: '30 minutes before' },
  { minutes: 10, label: '10 minutes before' },
];

/** Reminder states that still represent an outstanding cloud reminder. */
export const ACTIVE_REMINDER_STATUSES = ['pending', 'scheduled', 'failed'];

export function normalizeOffsets(offsets) {
  if (!Array.isArray(offsets)) return [];
  const clean = offsets
    .map((n) => Number(n))
    .filter((n) => Number.isFinite(n) && n > 0 && n <= MAX_OFFSET_MINUTES)
    .map((n) => Math.round(n));
  return [...new Set(clean)].sort((a, b) => b - a);
}

export function isActiveReminder(reminder) {
  return Boolean(reminder) && ACTIVE_REMINDER_STATUSES.includes(reminder.status);
}

export function reminderKey(reminder) {
  if (reminder.kind === 'custom') return `custom:${new Date(reminder.fireAt).toISOString()}`;
  return `offset:${reminder.offsetMinutes}`;
}

/**
 * All reminders implied by a task's settings.
 * With includePast=false (default) only future fire times are returned.
 */
export function computeReminderPlan(task, { now = new Date(), includePast = false } = {}) {
  if (!task || task.completed) return [];
  const nowMs = now.getTime();
  const plan = [];

  if (task.reminderMode === 'offsets' && task.deadline) {
    const deadlineMs = Date.parse(task.deadline);
    if (Number.isFinite(deadlineMs)) {
      for (const offsetMinutes of normalizeOffsets(task.reminderOffsets)) {
        const fireMs = deadlineMs - offsetMinutes * 60000;
        if (!includePast && fireMs <= nowMs) continue;
        plan.push({
          key: `offset:${offsetMinutes}`,
          kind: 'offset',
          offsetMinutes,
          fireAt: new Date(fireMs).toISOString(),
        });
      }
    }
  } else if (task.reminderMode === 'custom' && task.customReminderAt) {
    const fireMs = Date.parse(task.customReminderAt);
    if (Number.isFinite(fireMs) && (includePast || fireMs > nowMs)) {
      plan.push({
        key: `custom:${new Date(fireMs).toISOString()}`,
        kind: 'custom',
        offsetMinutes: null,
        fireAt: new Date(fireMs).toISOString(),
      });
    }
  }

  return plan.sort((a, b) => a.fireAt.localeCompare(b.fireAt));
}

/**
 * Compare the outstanding reminders of a task with the desired plan.
 *
 * - existing entries whose key is gone are cancelled
 * - existing entries whose fire time moved are updated in place
 * - already-past reminders that still exist are kept (the cloud may be about
 *   to send them; cancelling locally would not unsend and loses track)
 * - new entries in the past are not created (avoids an instant email burst
 *   when a user adds several offsets to a task due in 10 minutes)
 *
 * @param {Array} existing reminders currently stored for the task
 * @param {Array} plan from computeReminderPlan(..., { includePast: true })
 * @returns {{create: Array, update: Array, cancel: Array, unchanged: Array}}
 */
export function diffReminderPlan(existing, plan, { now = new Date() } = {}) {
  const active = (existing ?? []).filter(isActiveReminder);
  const desired = new Map((plan ?? []).map((entry) => [entry.key, entry]));
  const seen = new Set();
  const result = { create: [], update: [], cancel: [], unchanged: [] };

  for (const reminder of active) {
    const key = reminderKey(reminder);
    const target = desired.get(key);
    if (!target) {
      result.cancel.push(reminder);
      continue;
    }
    if (seen.has(key)) {
      // Duplicate active reminder for the same key: keep one, cancel the rest.
      result.cancel.push(reminder);
      continue;
    }
    seen.add(key);
    if (new Date(reminder.fireAt).toISOString() !== target.fireAt) {
      result.update.push({ reminder, fireAt: target.fireAt });
    } else {
      result.unchanged.push(reminder);
    }
  }

  const nowMs = now.getTime();
  for (const [key, target] of desired) {
    if (seen.has(key)) continue;
    if (Date.parse(target.fireAt) <= nowMs) continue;
    result.create.push(target);
  }

  return result;
}
