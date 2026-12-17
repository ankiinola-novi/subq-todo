/**
 * Task input validation (pure).
 */
import { normalizeOffsets } from './reminderPlan.js';

export const PRIORITIES = ['low', 'medium', 'high'];
export const REMINDER_MODES = ['none', 'offsets', 'custom'];
export const MAX_TITLE = 200;
export const MAX_TEXT = 5000;

export function validateTaskInput(input = {}, { now = new Date() } = {}) {
  const errors = {};
  const warnings = [];
  const title = String(input.title ?? '').trim();
  const description = String(input.description ?? '').trim();
  const notes = String(input.notes ?? '').trim();
  const category = String(input.category ?? '').trim() || 'Inbox';
  const priority = input.priority ?? 'medium';
  const reminderMode = input.reminderMode ?? 'none';
  const reminderOffsets = normalizeOffsets(input.reminderOffsets);
  const deadline = input.deadline ? new Date(input.deadline) : null;
  const customReminderAt = input.customReminderAt ? new Date(input.customReminderAt) : null;

  if (!title) errors.title = 'Give the task a title.';
  else if (title.length > MAX_TITLE) errors.title = `Keep the title under ${MAX_TITLE} characters.`;

  if (description.length > MAX_TEXT) errors.description = `Description is too long (max ${MAX_TEXT}).`;
  if (notes.length > MAX_TEXT) errors.notes = `Notes are too long (max ${MAX_TEXT}).`;
  if (category.length > 60) errors.category = 'Category name is too long.';
  if (!PRIORITIES.includes(priority)) errors.priority = 'Pick a valid priority.';
  if (!REMINDER_MODES.includes(reminderMode)) errors.reminderMode = 'Pick a valid reminder mode.';

  if (input.deadline && (!deadline || Number.isNaN(deadline.getTime()))) errors.deadline = 'That deadline is not a valid date.';

  if (reminderMode === 'offsets') {
    if (!deadline || Number.isNaN(deadline.getTime())) {
      errors.deadline = 'A deadline is required for "before deadline" reminders.';
    } else if (!reminderOffsets.length) {
      errors.reminderOffsets = 'Choose at least one reminder.';
    } else {
      const allPast = reminderOffsets.every((minutes) => deadline.getTime() - minutes * 60000 <= now.getTime());
      if (allPast) warnings.push('All of these reminders are already in the past and will be skipped.');
    }
  }

  if (reminderMode === 'custom') {
    if (!customReminderAt || Number.isNaN(customReminderAt.getTime())) {
      errors.customReminderAt = 'Pick a valid reminder date and time.';
    } else if (customReminderAt.getTime() <= now.getTime()) {
      warnings.push('This reminder time is in the past; it will be skipped.');
    }
  }

  return {
    ok: Object.keys(errors).length === 0,
    errors,
    warnings,
    value: {
      title,
      description,
      notes,
      category,
      priority,
      deadline: deadline && !Number.isNaN(deadline.getTime()) ? deadline.toISOString() : null,
      reminderMode,
      reminderOffsets,
      customReminderAt:
        customReminderAt && !Number.isNaN(customReminderAt.getTime()) ? customReminderAt.toISOString() : null,
    },
  };
}
