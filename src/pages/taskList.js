import { h, mount } from '../utils/dom.js';
import { icon } from '../components/icons.js';
import { taskItem } from '../components/taskItem.js';
import { emptyState } from '../components/emptyState.js';
import { openTaskModal } from '../components/taskModal.js';
import { confirmDialog } from '../components/modal.js';
import { toast } from '../components/toast.js';
import { listTasks } from '../database/tasks.js';
import { getSettings } from '../database/settings.js';
import { getAllReminders } from '../services/reminders.js';
import { removeTask, toggleTaskArchived, toggleTaskCompleted } from '../services/taskService.js';
import { filterTasks, groupByDeadlineDay } from '../domain/taskQuery.js';
import { formatLongDate } from '../utils/date.js';

const VIEW_META = {
  inbox: { title: 'Inbox', subtitle: 'Unsorted tasks waiting for a category or date.', iconName: 'inbox' },
  all: { title: 'All tasks', subtitle: 'Everything that is not archived.', iconName: 'tasks' },
  today: { title: 'Today', subtitle: 'Due today. Overdue items have their own view.', iconName: 'today' },
  upcoming: { title: 'Upcoming', subtitle: 'Tasks with a deadline after today.', iconName: 'upcoming' },
  overdue: { title: 'Overdue', subtitle: 'Past their deadline and still open.', iconName: 'overdue' },
  completed: { title: 'Completed', subtitle: 'Done and dusted. Reopen or archive them.', iconName: 'completed' },
  archived: { title: 'Archived', subtitle: 'Out of the way, not forgotten.', iconName: 'archive' },
};

function countActiveReminders(reminders) {
  const map = new Map();
  for (const reminder of reminders) {
    if (!['pending', 'scheduled'].includes(reminder.status)) continue;
    map.set(reminder.taskId, (map.get(reminder.taskId) ?? 0) + 1);
  }
  return map;
}

function selectControl(label, options, value, onChange) {
  const select = h(
    'select',
    { class: 'input select toolbar-select', 'aria-label': label, onChange: (event) => onChange(event.target.value) },
    ...options.map(([optionValue, optionLabel]) => h('option', { value: optionValue }, optionLabel)),
  );
  select.value = value;
  return select;
}

export async function renderTaskList(root, { view = 'all', params = {}, refresh } = {}) {
  const meta = VIEW_META[view] ?? VIEW_META.all;
  const [initialTasks, initialReminders, settings] = await Promise.all([listTasks(), getAllReminders(), getSettings()]);
  let tasks = initialTasks;
  let reminders = initialReminders;
  let counts = countActiveReminders(reminders);
  const now = new Date();

  const filters = {
    view,
    search: params.search ?? '',
    category: params.category ?? '',
    priority: params.priority ?? '',
    status: params.status ?? '',
    sort: params.sort ?? settings.ui?.sort ?? 'deadline',
  };

  const categories = [...new Set([...(settings.categories ?? []), ...tasks.map((task) => task.category || 'Inbox')])].sort((a, b) => a.localeCompare(b));
  const listContainer = h('div', { class: 'task-list' });
  const countLabel = h('span', { class: 'toolbar-count' });
  const archiveAllButton =
    view === 'completed'
      ? h(
          'button',
          { class: 'button ghost small', type: 'button' },
          h('span', { html: icon('archive', 15) }),
          'Archive all completed',
        )
      : null;

  const reload = async () => {
    [tasks, reminders] = await Promise.all([listTasks(), getAllReminders()]);
    counts = countActiveReminders(reminders);
    renderList();
    updateArchiveButton();
  };

  const edit = async (task) => {
    await openTaskModal({ task, onSaved: reload });
  };

  const toggle = async (task) => {
    const { warning } = await toggleTaskCompleted(task.id, !task.completed);
    if (warning) toast(warning, { type: 'warning' });
    await reload();
  };

  const archive = async (task) => {
    await toggleTaskArchived(task.id, !task.archived);
    toast(task.archived ? 'Task restored' : 'Task archived', { type: 'success' });
    await reload();
  };

  const remove = async (task) => {
    const confirmed = await confirmDialog({
      title: 'Delete this task?',
      message: `"${task.title}" and all of its reminders will be removed. This cannot be undone.`,
      confirmLabel: 'Delete task',
      danger: true,
    });
    if (!confirmed) return;
    await removeTask(task.id);
    toast('Task deleted', { type: 'success' });
    await reload();
  };

  function renderList() {
    const filtered = filterTasks(tasks, filters, now);
    countLabel.textContent = `${filtered.length} task${filtered.length === 1 ? '' : 's'}`;
    if (!filtered.length) {
      const hasFilters = Boolean(filters.search || filters.category || filters.priority || filters.status);
      if (hasFilters) {
        mount(listContainer, emptyState({ iconName: 'search', title: 'No matching tasks', message: 'Try a different search or clear the filters.' }));
      } else {
        const copy = {
          inbox: ['Inbox zero', 'Everything in your inbox has been sorted or completed.'],
          all: ['No tasks yet', 'Create your first task and it will show up here.'],
          today: ['Nothing due today', 'Tasks with today’s deadline appear here.'],
          upcoming: ['Nothing upcoming', 'Tasks with a future deadline appear here.'],
          overdue: ['Nothing overdue', 'You are on top of everything.'],
          completed: ['Nothing completed yet', 'Finished tasks will collect here.'],
          archived: ['Archive is empty', 'Archived tasks can be restored at any time.'],
        }[view] ?? ['Nothing here', ''];
        mount(
          listContainer,
          emptyState({
            iconName: meta.iconName,
            title: copy[0],
            message: copy[1],
            action: ['inbox', 'all', 'today', 'upcoming'].includes(view)
              ? h('button', { class: 'button primary small', type: 'button', onClick: () => openTaskModal({ onSaved: reload }) }, 'New task')
              : null,
          }),
        );
      }
      return;
    }
    const renderRow = (task) =>
      taskItem(task, {
        now,
        onToggle: task.archived ? null : () => toggle(task),
        onEdit: () => edit(task),
        onArchive: () => archive(task),
        onDelete: () => remove(task),
        reminderCount: counts.get(task.id) ?? 0,
      });

    if (view === 'upcoming' && filters.sort === 'deadline' && !filters.search) {
      const groups = groupByDeadlineDay(filtered, now).filter((group) => group.date.getTime() > new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime());
      if (groups.length) {
        mount(
          listContainer,
          ...groups.map((group) =>
            h(
              'section',
              { class: 'day-group' },
              h(
                'header',
                { class: 'day-group-header' },
                h('h2', { class: 'day-group-title' }, group.date.toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' })),
                h('span', { class: 'day-group-count' }, String(group.tasks.length)),
              ),
              h('div', { class: 'task-stack' }, ...group.tasks.map(renderRow)),
            ),
          ),
        );
        return;
      }
    }

    mount(listContainer, h('div', { class: 'task-stack' }, ...filtered.map(renderRow)));
  }

  function updateArchiveButton() {
    if (!archiveAllButton) return;
    const count = tasks.filter((task) => task.completed && !task.archived).length;
    archiveAllButton.disabled = count === 0;
    mount(
      archiveAllButton,
      h('span', { html: icon('archive', 15) }),
      count ? `Archive ${count} completed` : 'Archive all completed',
    );
  }

  if (archiveAllButton) {
    archiveAllButton.addEventListener('click', async () => {
      const completed = tasks.filter((task) => task.completed && !task.archived);
      if (!completed.length) return;
      const confirmed = await confirmDialog({
        title: 'Archive completed tasks?',
        message: `${completed.length} completed task${completed.length === 1 ? '' : 's'} will move to the archive. You can restore them later.`,
        confirmLabel: 'Archive',
      });
      if (!confirmed) return;
      for (const task of completed) await toggleTaskArchived(task.id, true);
      toast('Completed tasks archived', { type: 'success' });
      await reload();
    });
  }

  const searchInput = h('input', {
    class: 'input search-input',
    type: 'search',
    placeholder: 'Search tasks, notes, categories…',
    value: filters.search,
    'aria-label': 'Search tasks',
    onInput: (event) => {
      filters.search = event.target.value;
      renderList();
    },
  });

  const toolbar = h(
    'div',
    { class: 'toolbar' },
    h('div', { class: 'search-field' }, h('span', { class: 'search-icon', html: icon('search', 16) }), searchInput),
    selectControl(
      'Filter by category',
      [['', 'All categories'], ...categories.map((category) => [category, category])],
      filters.category,
      (value) => {
        filters.category = value;
        renderList();
      },
    ),
    selectControl(
      'Filter by priority',
      [
        ['', 'Any priority'],
        ['high', 'High priority'],
        ['medium', 'Medium priority'],
        ['low', 'Low priority'],
      ],
      filters.priority,
      (value) => {
        filters.priority = value;
        renderList();
      },
    ),
    selectControl(
      'Filter by status',
      [
        ['', 'Any status'],
        ['active', 'Active'],
        ['completed', 'Completed'],
      ],
      filters.status,
      (value) => {
        filters.status = value;
        renderList();
      },
    ),
    selectControl(
      'Sort tasks',
      [
        ['deadline', 'Sort: deadline'],
        ['created', 'Sort: newest'],
        ['updated', 'Sort: recently edited'],
        ['priority', 'Sort: priority'],
        ['title', 'Sort: title'],
      ],
      filters.sort,
      (value) => {
        filters.sort = value;
        renderList();
      },
    ),
  );

  mount(
    root,
    h(
      'div',
      { class: 'page task-list-page' },
      h(
        'header',
        { class: 'page-header' },
        h(
          'div',
          {},
          h('p', { class: 'eyebrow' }, formatLongDate(now)),
          h('h1', { class: 'page-title' }, meta.title),
          h('p', { class: 'page-subtitle' }, meta.subtitle),
        ),
        h(
          'div',
          { class: 'header-actions' },
          archiveAllButton,
          h(
            'button',
            { class: 'button primary', type: 'button', onClick: () => openTaskModal({ onSaved: reload }) },
            h('span', { html: icon('plus', 16) }),
            'New task',
          ),
        ),
      ),
      toolbar,
      h(
        'div',
        { class: 'toolbar-meta' },
        countLabel,
        (filters.search || filters.category || filters.priority || filters.status)
          ? h(
              'button',
              {
                class: 'link-button',
                type: 'button',
                onClick: () => {
                  filters.search = '';
                  filters.category = '';
                  filters.priority = '';
                  filters.status = '';
                  searchInput.value = '';
                  for (const select of Array.from(toolbar.querySelectorAll('select')).slice(0, 3)) select.value = '';
                  renderList();
                },
              },
              'Clear filters',
            )
          : null,
      ),
      listContainer,
    ),
  );

  renderList();
  updateArchiveButton();
}
