import { h, mount } from '../utils/dom.js';
import { icon } from '../components/icons.js';
import { taskItem } from '../components/taskItem.js';
import { emptyState } from '../components/emptyState.js';
import { openTaskModal } from '../components/taskModal.js';
import { toast } from '../components/toast.js';
import { listTasks } from '../database/tasks.js';
import { getAllReminders } from '../services/reminders.js';
import { toggleTaskCompleted, saveTask } from '../services/taskService.js';
import { filterTasks, getDashboardStats, nextUpcoming } from '../domain/taskQuery.js';
import { formatDate, formatLongDate, formatTime, greeting } from '../utils/date.js';
import { navigate } from '../services/navigation.js';

function statCard({ label, value, iconName, href, tone = '' }) {
  return h(
    'a',
    { class: `stat-card ${tone}`.trim(), href },
    h('span', { class: 'stat-icon', html: icon(iconName, 18) }),
    h('span', { class: 'stat-value' }, String(value)),
    h('span', { class: 'stat-label' }, label),
  );
}

function panel({ title, subtitle = null, action = null, body, className = '' }) {
  return h(
    'section',
    { class: `panel ${className}`.trim() },
    h(
      'header',
      { class: 'panel-header' },
      h('div', {}, h('h2', { class: 'panel-title' }, title), subtitle ? h('p', { class: 'panel-subtitle' }, subtitle) : null),
      action,
    ),
    body,
  );
}

function activeReminderCounts(reminders) {
  const map = new Map();
  for (const reminder of reminders) {
    if (!['pending', 'scheduled'].includes(reminder.status)) continue;
    map.set(reminder.taskId, (map.get(reminder.taskId) ?? 0) + 1);
  }
  return map;
}

export async function renderDashboard(root, { refresh } = {}) {
  const [tasks, reminders] = await Promise.all([listTasks(), getAllReminders()]);
  const now = new Date();
  const stats = getDashboardStats(tasks, now);
  const todayTasks = filterTasks(tasks, { view: 'today', sort: 'deadline' }, now);
  const overdueTasks = filterTasks(tasks, { view: 'overdue', sort: 'deadline' }, now);
  const upcoming = nextUpcoming(tasks, now, 6);
  const counts = activeReminderCounts(reminders);

  const toggle = async (task) => {
    const { warning } = await toggleTaskCompleted(task.id, !task.completed);
    if (warning) toast(warning, { type: 'warning' });
    await refresh();
  };
  const edit = async (task) => {
    await openTaskModal({ task, onSaved: refresh });
  };

  const quickInput = h('input', {
    class: 'quick-add-input',
    type: 'text',
    maxLength: 200,
    placeholder: 'Quick add a task and press Enter…',
    'aria-label': 'Quick task title',
  });
  const quickAdd = h(
    'form',
    {
      class: 'quick-add',
      onSubmit: async (event) => {
        event.preventDefault();
        const title = quickInput.value.trim();
        if (!title) {
          quickInput.focus();
          return;
        }
        try {
          await saveTask({ title, category: 'Inbox', priority: 'medium' });
          quickInput.value = '';
          toast('Task added', { type: 'success' });
          await refresh();
        } catch (error) {
          toast(error?.message || 'Could not add the task.', { type: 'error' });
        }
      },
    },
    h('span', { class: 'quick-add-icon', html: icon('plus', 18) }),
    quickInput,
    h('button', { class: 'button primary small', type: 'submit' }, 'Add'),
  );

  const newTask = async () => {
    await openTaskModal({ onSaved: refresh });
  };

  const todayBody = h('div', { class: 'task-stack' });
  if (overdueTasks.length) {
    todayBody.append(
      h('div', { class: 'section-label-row' }, h('span', { class: 'section-label danger' }, 'Overdue'), h('span', { class: 'section-count' }, String(overdueTasks.length))),
      ...overdueTasks.map((task) =>
        taskItem(task, {
          now,
          onToggle: () => toggle(task),
          onEdit: () => edit(task),
          reminderCount: counts.get(task.id) ?? 0,
          compact: true,
        }),
      ),
    );
  }
  if (todayTasks.length) {
    todayBody.append(
      overdueTasks.length ? h('div', { class: 'section-label-row' }, h('span', { class: 'section-label' }, 'Today'), h('span', { class: 'section-count' }, String(todayTasks.length))) : null,
      ...todayTasks.map((task) =>
        taskItem(task, {
          now,
          onToggle: () => toggle(task),
          onEdit: () => edit(task),
          reminderCount: counts.get(task.id) ?? 0,
          compact: true,
        }),
      ),
    );
  }
  if (!todayTasks.length && !overdueTasks.length) {
    todayBody.append(
      emptyState({
        iconName: 'today',
        title: 'Nothing due today',
        message: 'Enjoy the breathing room, or plan something ahead.',
        compact: true,
        action: h('button', { class: 'button ghost small', type: 'button', onClick: newTask }, 'Plan a task'),
      }),
    );
  }

  const upcomingBody = upcoming.length
    ? h(
        'ul',
        { class: 'deadline-list' },
        ...upcoming.map((task) =>
          h(
            'li',
            { class: 'deadline-row' },
            h(
              'button',
              { class: 'deadline-main', type: 'button', onClick: () => edit(task) },
              h('span', { class: 'deadline-date' }, h('strong', {}, formatDate(task.deadline, { day: 'numeric' })), h('span', {}, formatDate(task.deadline, { month: 'short' }))),
              h(
                'span',
                { class: 'deadline-info' },
                h('span', { class: 'deadline-title' }, task.title),
                h('span', { class: 'deadline-meta' }, `${formatTime(task.deadline)} · ${task.category || 'Inbox'}`),
              ),
            ),
            h('span', { class: `priority-dot priority-${task.priority}`, title: `${task.priority} priority` }),
          ),
        ),
      )
    : emptyState({ iconName: 'upcoming', title: 'No upcoming deadlines', message: 'Tasks with a deadline will appear here.', compact: true });

  mount(
    root,
    h(
      'div',
      { class: 'page dashboard-page' },
      h(
        'header',
        { class: 'page-header' },
        h(
          'div',
          {},
          h('p', { class: 'eyebrow' }, formatLongDate(now)),
          h('h1', { class: 'page-title' }, `${greeting(now)}.`),
          h('p', { class: 'page-subtitle' }, stats.active ? `${stats.active} active task${stats.active === 1 ? '' : 's'}${stats.overdue ? ` · ${stats.overdue} overdue` : ''}.` : 'A clean slate. What are we working on?'),
        ),
        h(
          'button',
          { class: 'button primary', type: 'button', onClick: newTask },
          h('span', { html: icon('plus', 16) }),
          'New task',
        ),
      ),
      h(
        'div',
        { class: 'stat-grid' },
        statCard({ label: 'Due today', value: stats.today, iconName: 'today', href: '#/today', tone: 'tone-accent' }),
        statCard({ label: 'Upcoming', value: stats.upcoming, iconName: 'upcoming', href: '#/upcoming' }),
        statCard({ label: 'Overdue', value: stats.overdue, iconName: 'overdue', href: '#/overdue', tone: stats.overdue ? 'tone-danger' : '' }),
        statCard({ label: 'Completed', value: stats.completed, iconName: 'completed', href: '#/completed' }),
      ),
      quickAdd,
      h(
        'div',
        { class: 'dashboard-grid' },
        panel({
          title: "Today's focus",
          subtitle: 'Overdue first, then what is due today.',
          action: h('a', { class: 'panel-link', href: '#/today' }, 'Open', h('span', { html: icon('arrow-right', 14) })),
          body: todayBody,
        }),
        panel({
          title: 'Upcoming deadlines',
          subtitle: 'The next things with a date attached.',
          action: h('a', { class: 'panel-link', href: '#/upcoming' }, 'View all', h('span', { html: icon('arrow-right', 14) })),
          body: upcomingBody,
        }),
      ),
      h(
        'div',
        { class: 'dashboard-footer-note' },
        h('span', { html: icon('shield', 15) }),
        h('span', {}, 'Tasks and notes live only in this browser. Reminder emails contain no task details.'),
        h('a', { href: '#/settings' }, 'Reminder setup'),
      ),
    ),
  );
}
