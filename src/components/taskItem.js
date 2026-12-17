import { h } from '../utils/dom.js';
import { icon } from './icons.js';
import { formatDateTime, formatTimeUntil } from '../utils/date.js';
import { isOverdue } from '../domain/taskQuery.js';

const PRIORITY_LABEL = { low: 'Low', medium: 'Medium', high: 'High' };

function metaChip(iconName, text, extraClass = '') {
  return h(
    'span',
    { class: `meta-chip ${extraClass}`.trim() },
    h('span', { class: 'meta-chip-icon', html: icon(iconName, 13) }),
    h('span', {}, text),
  );
}

/**
 * One task row, shared by the dashboard and list pages.
 */
export function taskItem(
  task,
  {
    now = new Date(),
    onToggle = null,
    onEdit = null,
    onArchive = null,
    onDelete = null,
    reminderCount = 0,
    compact = false,
    showActions = true,
  } = {},
) {
  const overdue = isOverdue(task, now);
  const actions = [];
  const actionButton = (iconName, label, handler, extraClass = '') =>
    h(
      'button',
      {
        class: `icon-button task-action ${extraClass}`.trim(),
        type: 'button',
        title: label,
        'aria-label': label,
        onClick: handler,
      },
      h('span', { html: icon(iconName, 16) }),
    );

  if (showActions) {
    if (onEdit) actions.push(actionButton('edit', 'Edit task', onEdit));
    if (onArchive) actions.push(actionButton(task.archived ? 'undo' : 'archive', task.archived ? 'Restore from archive' : 'Archive task', onArchive));
    if (onDelete) actions.push(actionButton('trash', 'Delete task', onDelete, 'danger'));
  }

  const checkbox = onToggle
    ? h(
        'button',
        {
          class: `task-check ${task.completed ? 'is-checked' : ''}`.trim(),
          type: 'button',
          role: 'checkbox',
          'aria-checked': String(Boolean(task.completed)),
          'aria-label': task.completed ? `Reopen "${task.title}"` : `Complete "${task.title}"`,
          onClick: onToggle,
        },
        h('span', { html: icon('check', 14) }),
      )
    : h('span', { class: `task-check static ${task.completed ? 'is-checked' : ''}`.trim(), 'aria-hidden': 'true' }, h('span', { html: icon('check', 14) }));

  const title = onEdit
    ? h('button', { class: 'task-title', type: 'button', onClick: onEdit }, task.title)
    : h('span', { class: 'task-title' }, task.title);

  const meta = h(
    'div',
    { class: 'task-meta' },
    metaChip('tag', task.category || 'Inbox'),
    h(
      'span',
      { class: `priority-badge priority-${task.priority}` },
      h('span', { class: 'priority-dot', 'aria-hidden': 'true' }),
      PRIORITY_LABEL[task.priority] ?? task.priority,
    ),
    task.deadline ? metaChip('clock', `${formatDateTime(task.deadline)} · ${formatTimeUntil(task.deadline, now)}`, overdue ? 'is-overdue' : '') : null,
    reminderCount > 0 ? metaChip('bell', `${reminderCount} reminder${reminderCount === 1 ? '' : 's'}`) : null,
    task.archived ? metaChip('archive', 'Archived') : null,
    task.completed && task.completedAt ? metaChip('check-circle', 'Completed') : null,
  );

  return h(
    'article',
    { class: `task-item ${task.completed ? 'is-completed' : ''} ${overdue ? 'is-overdue' : ''} ${compact ? 'compact' : ''}`.trim(), dataset: { taskId: task.id } },
    checkbox,
    h(
      'div',
      { class: 'task-main' },
      h('div', { class: 'task-title-row' }, title, overdue ? h('span', { class: 'badge danger' }, 'Overdue') : null),
      !compact && task.description ? h('p', { class: 'task-description' }, task.description) : null,
      meta,
    ),
    actions.length ? h('div', { class: 'task-actions' }, ...actions) : null,
  );
}
