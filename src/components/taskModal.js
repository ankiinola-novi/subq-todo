import { h, mount } from '../utils/dom.js';
import { openModal } from './modal.js';
import { toast } from './toast.js';
import { icon } from './icons.js';
import { getSettings } from '../database/settings.js';
import { normalizeOffsets, REMINDER_PRESETS } from '../domain/reminderPlan.js';
import { validateTaskInput } from '../domain/validation.js';
import { saveTask, ValidationError } from '../services/taskService.js';
import {
  combineLocalDateTime,
  formatDateTime,
  formatDuration,
  formatTimeUntil,
  fromDateTimeLocalValue,
  toDateInputValue,
  toDateTimeLocalValue,
  toTimeInputValue,
} from '../utils/date.js';

const MODES = [
  { mode: 'none', label: 'No reminder', hint: 'Deadline only' },
  { mode: 'offsets', label: 'Before deadline', hint: 'Multiple reminders' },
  { mode: 'custom', label: 'Custom time', hint: 'One exact moment' },
];

function field(labelText, input, { errorKey = null, hint = null, className = '' } = {}) {
  const id = input.id || `field-${errorKey ?? Math.random().toString(36).slice(2)}`;
  if (!input.id) input.id = id;
  return h(
    'div',
    { class: `form-field ${className}`.trim() },
    h('label', { class: 'field-label', for: id }, labelText),
    input,
    hint ? h('p', { class: 'field-hint' }, hint) : null,
    errorKey ? h('p', { class: 'field-error', dataset: { error: errorKey } }) : null,
  );
}

/**
 * Create/edit task dialog. Resolves when the dialog closes.
 */
export async function openTaskModal({ task = null, defaults = {}, onSaved = null } = {}) {
  const settings = await getSettings();
  const isEdit = Boolean(task);
  const now = new Date();

  const state = {
    priority: task?.priority ?? 'medium',
    mode: task?.reminderMode ?? 'none',
    offsets: normalizeOffsets(task?.reminderOffsets?.length ? task.reminderOffsets : [30]),
    customAt: task?.customReminderAt ? toDateTimeLocalValue(task.customReminderAt) : '',
    saving: false,
  };

  const titleInput = h('input', {
    class: 'input',
    id: 'task-title',
    name: 'title',
    type: 'text',
    maxLength: 200,
    placeholder: 'What needs to be done?',
    value: task?.title ?? defaults.title ?? '',
    autofocus: true,
    autocomplete: 'off',
  });
  const descriptionInput = h('textarea', {
    class: 'input textarea',
    id: 'task-description',
    rows: 3,
    maxLength: 5000,
    placeholder: 'Add details (optional)',
  });
  descriptionInput.value = task?.description ?? '';
  const notesInput = h('textarea', {
    class: 'input textarea',
    id: 'task-notes',
    rows: 3,
    maxLength: 5000,
    placeholder: 'Anything private you want to remember',
  });
  notesInput.value = task?.notes ?? '';
  const categoryInput = h('input', {
    class: 'input',
    id: 'task-category',
    list: 'task-category-options',
    maxLength: 60,
    placeholder: 'Inbox',
    value: task?.category ?? defaults.category ?? 'Inbox',
    autocomplete: 'off',
  });
  const categoryList = h('datalist', { id: 'task-category-options' }, ...(settings.categories ?? []).map((name) => h('option', { value: name })));
  const deadlineDate = h('input', {
    class: 'input',
    id: 'task-deadline-date',
    type: 'date',
    value: task?.deadline ? toDateInputValue(task.deadline) : defaults.deadlineDate ?? '',
  });
  const deadlineTime = h('input', {
    class: 'input',
    id: 'task-deadline-time',
    type: 'time',
    value: task?.deadline ? toTimeInputValue(task.deadline) : defaults.deadlineTime ?? '17:00',
  });

  const deadlineError = h('p', { class: 'field-error', dataset: { error: 'deadline' } });
  const reminderError = h('p', { class: 'field-error', dataset: { error: 'reminder' } });

  /* ---------------- priority ---------------- */
  const priorityButtons = ['low', 'medium', 'high'].map((priority) =>
    h(
      'button',
      {
        type: 'button',
        class: `priority-option priority-${priority} ${state.priority === priority ? 'is-active' : ''}`.trim(),
        'aria-pressed': String(state.priority === priority),
        onClick: () => {
          state.priority = priority;
          for (const button of priorityButtons) {
            const active = button.dataset.priority === priority;
            button.classList.toggle('is-active', active);
            button.setAttribute('aria-pressed', String(active));
          }
        },
      },
      h('span', { class: 'priority-dot', 'aria-hidden': 'true' }),
      priority.charAt(0).toUpperCase() + priority.slice(1),
    ),
  );
  priorityButtons.forEach((button, index) => {
    button.dataset.priority = ['low', 'medium', 'high'][index];
  });

  /* ---------------- reminders ---------------- */
  const modeCards = h('div', { class: 'mode-cards' });
  const modeBody = h('div', { class: 'mode-body' });

  const deadlineIso = () => {
    if (!deadlineDate.value) return null;
    return combineLocalDateTime(deadlineDate.value, deadlineTime.value || '00:00');
  };

  const fireTimes = () => {
    const deadline = deadlineIso();
    if (!deadline) return [];
    return normalizeOffsets(state.offsets).map((minutes) => ({
      minutes,
      fireAt: new Date(Date.parse(deadline) - minutes * 60000).toISOString(),
    }));
  };

  function buildOffsetsBody() {
    const deadline = deadlineIso();
    const chips = REMINDER_PRESETS.map((preset) =>
      h(
        'button',
        {
          type: 'button',
          class: `chip ${state.offsets.includes(preset.minutes) ? 'is-active' : ''}`.trim(),
          'aria-pressed': String(state.offsets.includes(preset.minutes)),
          onClick: () => {
            state.offsets = state.offsets.includes(preset.minutes)
              ? state.offsets.filter((value) => value !== preset.minutes)
              : normalizeOffsets([...state.offsets, preset.minutes]);
            renderReminders();
          },
        },
        state.offsets.includes(preset.minutes) ? h('span', { html: icon('check', 13) }) : null,
        preset.label,
      ),
    );

    const amount = h('input', { class: 'input input-sm', type: 'number', min: '1', max: '365', value: '2', 'aria-label': 'Custom reminder amount' });
    const unit = h(
      'select',
      { class: 'input input-sm select', 'aria-label': 'Custom reminder unit' },
      h('option', { value: 'minutes' }, 'minutes'),
      h('option', { value: 'hours' }, 'hours'),
      h('option', { value: 'days' }, 'days'),
    );
    const addCustom = () =>
      h(
        'div',
        { class: 'offset-add' },
        amount,
        unit,
        h(
          'button',
          {
            type: 'button',
            class: 'button small ghost',
            onClick: () => {
              const value = Number(amount.value);
              if (!Number.isFinite(value) || value <= 0) return;
              const minutes = unit.value === 'days' ? value * 1440 : unit.value === 'hours' ? value * 60 : value;
              state.offsets = normalizeOffsets([...state.offsets, minutes]);
              renderReminders();
            },
          },
          'Add',
        ),
      );

    const selected = fireTimes();
    const list = selected.length
      ? h(
          'ul',
          { class: 'reminder-list' },
          ...selected.map(({ minutes, fireAt }) =>
            h(
              'li',
              { class: 'reminder-row' },
              h('span', { class: 'reminder-row-icon', html: icon('bell', 14) }),
              h('span', { class: 'reminder-row-label' }, `${formatDuration(minutes)} before`),
              h('span', { class: 'reminder-row-time' }, formatDateTime(fireAt)),
              Date.parse(fireAt) <= now.getTime() ? h('span', { class: 'badge warning' }, 'past') : null,
              h(
                'button',
                {
                  type: 'button',
                  class: 'icon-button tiny',
                  'aria-label': `Remove ${formatDuration(minutes)} reminder`,
                  onClick: () => {
                    state.offsets = state.offsets.filter((value) => value !== minutes);
                    renderReminders();
                  },
                },
                h('span', { html: icon('close', 13) }),
              ),
            ),
          ),
        )
      : h('p', { class: 'field-hint' }, 'Pick at least one reminder.');

    return h(
      'div',
      { class: 'stack' },
      deadline ? null : h('p', { class: 'inline-note warning' }, h('span', { html: icon('alert', 15) }), 'Set a deadline first so reminders know when to fire.'),
      h('div', { class: 'chip-row' }, ...chips),
      addCustom(),
      list,
    );
  }

  function buildCustomBody() {
    const input = h('input', {
      class: 'input',
      type: 'datetime-local',
      id: 'task-custom-reminder',
      value: state.customAt,
      onInput: (event) => {
        state.customAt = event.target.value;
        updateCustomPreview();
      },
    });
    const preview = h('p', { class: 'field-hint' });
    function updateCustomPreview() {
      const iso = fromDateTimeLocalValue(state.customAt);
      if (!iso) {
        preview.textContent = 'Pick the exact date and time.';
        preview.classList.remove('is-overdue');
        return;
      }
      const past = Date.parse(iso) <= Date.now();
      preview.textContent = past
        ? `${formatDateTime(iso)} is in the past and will be skipped.`
        : `${formatDateTime(iso)} (${formatTimeUntil(iso)})`;
      preview.classList.toggle('is-overdue', past);
    }
    updateCustomPreview();
    return h(
      'div',
      { class: 'stack' },
      h(
        'div',
        { class: 'inline-row' },
        input,
        state.customAt
          ? h(
              'button',
              {
                type: 'button',
                class: 'button ghost small',
                onClick: () => {
                  state.customAt = '';
                  renderReminders();
                },
              },
              'Clear',
            )
          : null,
      ),
      preview,
    );
  }

  function renderReminders() {
    mount(
      modeCards,
      ...MODES.map(({ mode, label, hint }) =>
        h(
          'button',
          {
            type: 'button',
            class: `mode-card ${state.mode === mode ? 'is-active' : ''}`.trim(),
            'aria-pressed': String(state.mode === mode),
            onClick: () => {
              state.mode = mode;
              renderReminders();
            },
          },
          h('span', { class: 'mode-card-label' }, label),
          h('span', { class: 'mode-card-hint' }, hint),
        ),
      ),
    );
    if (state.mode === 'none') {
      mount(modeBody, h('p', { class: 'field-hint' }, 'No email will be sent. The deadline still shows in the app.'));
    } else if (state.mode === 'offsets') {
      mount(modeBody, buildOffsetsBody());
    } else {
      mount(modeBody, buildCustomBody());
    }
  }

  deadlineDate.addEventListener('change', renderReminders);
  deadlineTime.addEventListener('change', renderReminders);
  renderReminders();

  /* ---------------- form ---------------- */
  const form = h(
    'form',
    {
      class: 'task-form',
      id: 'task-form',
      novalidate: true,
      onSubmit: (event) => {
        event.preventDefault();
        submit();
      },
    },
    field('Title', titleInput, { errorKey: 'title' }),
    field('Description', descriptionInput, { errorKey: 'description' }),
    h(
      'div',
      { class: 'form-field' },
      h('label', { class: 'field-label', for: 'task-deadline-date' }, 'Deadline'),
      h(
        'div',
        { class: 'deadline-row' },
        deadlineDate,
        deadlineTime,
        deadlineDate.value
          ? h(
              'button',
              {
                type: 'button',
                class: 'button ghost small',
                onClick: () => {
                  deadlineDate.value = '';
                  deadlineTime.value = '';
                  renderReminders();
                },
              },
              'Clear',
            )
          : null,
      ),
      h('p', { class: 'field-hint' }, 'Stored in UTC, shown in your local timezone.'),
      deadlineError,
    ),
    h(
      'section',
      { class: 'form-field reminder-field' },
      h('span', { class: 'field-label' }, 'Email reminders'),
      h('p', { class: 'field-hint' }, 'Generic emails only — task titles and notes never leave this device.'),
      modeCards,
      modeBody,
      reminderError,
    ),
    h(
      'div',
      { class: 'form-row' },
      field('Category', categoryInput, { errorKey: 'category' }),
      h(
        'div',
        { class: 'form-field' },
        h('span', { class: 'field-label' }, 'Priority'),
        h('div', { class: 'priority-options' }, ...priorityButtons),
        h('p', { class: 'field-error', dataset: { error: 'priority' } }),
      ),
    ),
    h(
      'details',
      { class: 'form-details', open: Boolean(task?.notes) },
      h('summary', {}, 'Personal notes (never leave this device)'),
      notesInput,
      h('p', { class: 'field-error', dataset: { error: 'notes' } }),
    ),
    categoryList,
  );

  const saveButton = h(
    'button',
    { class: 'button primary', type: 'submit', form: 'task-form' },
    isEdit ? 'Save changes' : 'Create task',
  );
  const modal = openModal({
    title: isEdit ? 'Edit task' : 'New task',
    subtitle: isEdit ? 'Changes are saved on this device and reminders are resynced.' : 'Everything stays on this device except the minimal reminder metadata.',
    size: 'lg',
    content: form,
    footer: [h('button', { class: 'button ghost', type: 'button', onClick: () => modal.close('cancel') }, 'Cancel'), saveButton],
  });

  function showErrors(errors) {
    for (const el of form.querySelectorAll('.field-error')) el.textContent = '';
    const targets = {
      title: 'title',
      description: 'description',
      notes: 'notes',
      category: 'category',
      deadline: 'deadline',
      reminderOffsets: 'reminder',
      customReminderAt: 'reminder',
      reminderMode: 'reminder',
      priority: 'priority',
    };
    for (const [key, message] of Object.entries(errors)) {
      const name = targets[key] ?? key;
      const el = form.querySelector(`[data-error="${name}"]`);
      if (el) el.textContent = message;
    }
    for (const input of form.querySelectorAll('.input')) input.classList.remove('is-invalid');
    const fieldMap = { title: titleInput, description: descriptionInput, notes: notesInput, category: categoryInput, deadline: deadlineDate };
    for (const key of Object.keys(errors)) {
      const input = fieldMap[key];
      if (input) input.classList.add('is-invalid');
    }
    const firstKey = Object.keys(errors)[0];
    (fieldMap[firstKey] ?? titleInput).focus();
  }

  async function submit() {
    if (state.saving) return;
    const errors = {};
    if (deadlineDate.value && !deadlineTime.value) errors.deadline = 'Add a time for the deadline.';
    const input = {
      title: titleInput.value,
      description: descriptionInput.value,
      notes: notesInput.value,
      category: categoryInput.value,
      priority: state.priority,
      deadline: deadlineIso(),
      reminderMode: state.mode,
      reminderOffsets: state.mode === 'offsets' ? normalizeOffsets(state.offsets) : [],
      customReminderAt: state.mode === 'custom' ? fromDateTimeLocalValue(state.customAt) : null,
    };
    const check = validateTaskInput(input, { now });
    const allErrors = { ...check.errors, ...errors };
    if (Object.keys(allErrors).length) {
      showErrors(allErrors);
      return;
    }
    state.saving = true;
    saveButton.disabled = true;
    saveButton.textContent = 'Saving…';
    try {
      const result = await saveTask(input, { taskId: task?.id ?? null });
      toast(isEdit ? 'Task updated' : 'Task created', { type: 'success' });
      for (const warning of result.warnings ?? []) toast(warning, { type: 'warning', duration: 6000 });
      modal.close('saved');
      onSaved?.(result.task);
    } catch (error) {
      if (error instanceof ValidationError) {
        showErrors(error.errors);
        for (const warning of error.warnings ?? []) toast(warning, { type: 'warning' });
      } else {
        toast(error?.message || 'Could not save the task.', { type: 'error' });
      }
      state.saving = false;
      saveButton.disabled = false;
      saveButton.textContent = isEdit ? 'Save changes' : 'Create task';
    }
  }

  return modal;
}
