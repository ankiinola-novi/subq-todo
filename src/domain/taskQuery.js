/**
 * Task querying, filtering and dashboard statistics (pure).
 * All "today"/"overdue" decisions use the local timezone.
 */
import { endOfLocalDay, isSameLocalDay, startOfLocalDay } from '../utils/date.js';

export const TASK_VIEWS = ['inbox', 'all', 'today', 'upcoming', 'overdue', 'completed', 'archived'];

export function isActive(task) {
  return Boolean(task) && !task.completed && !task.archived;
}

export function isOverdue(task, now = new Date()) {
  return isActive(task) && Boolean(task.deadline) && Date.parse(task.deadline) < now.getTime();
}

export function isDueToday(task, now = new Date()) {
  // Disjoint from isOverdue: a task that was already due earlier today belongs
  // in the Overdue view, not duplicated in Today.
  return isActive(task) && Boolean(task.deadline) && !isOverdue(task, now) && isSameLocalDay(task.deadline, now);
}

export function isUpcoming(task, now = new Date()) {
  return isActive(task) && Boolean(task.deadline) && Date.parse(task.deadline) > endOfLocalDay(now).getTime();
}

export function applyView(tasks, view, now = new Date()) {
  switch (view) {
    case 'inbox':
      return tasks.filter((t) => isActive(t) && (t.category || 'Inbox') === 'Inbox');
    case 'today':
      return tasks.filter((t) => isDueToday(t, now));
    case 'upcoming':
      return tasks.filter((t) => isUpcoming(t, now));
    case 'overdue':
      return tasks.filter((t) => isOverdue(t, now));
    case 'completed':
      return tasks.filter((t) => t.completed && !t.archived);
    case 'archived':
      return tasks.filter((t) => t.archived);
    case 'all':
    default:
      return tasks.filter((t) => !t.archived);
  }
}

function matchesSearch(task, needle) {
  if (!needle) return true;
  return [task.title, task.description, task.notes, task.category]
    .filter(Boolean)
    .some((value) => String(value).toLowerCase().includes(needle));
}

export function sortTasks(tasks, sort = 'deadline') {
  const list = [...tasks];
  switch (sort) {
    case 'created':
      return list.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    case 'updated':
      return list.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
    case 'priority': {
      const rank = { high: 0, medium: 1, low: 2 };
      return list.sort((a, b) => (rank[a.priority] ?? 3) - (rank[b.priority] ?? 3) || compareDeadlines(a, b));
    }
    case 'title':
      return list.sort((a, b) => a.title.localeCompare(b.title));
    case 'deadline':
    default:
      return list.sort(compareDeadlines);
  }
}

function compareDeadlines(a, b) {
  const am = a.deadline ? Date.parse(a.deadline) : Infinity;
  const bm = b.deadline ? Date.parse(b.deadline) : Infinity;
  if (am !== bm) return am - bm;
  return String(b.createdAt).localeCompare(String(a.createdAt));
}

/**
 * @param {Array} tasks
 * @param {{view?: string, search?: string, category?: string, priority?: string,
 *          status?: string, sort?: string}} filters
 */
export function filterTasks(tasks, filters = {}, now = new Date()) {
  const { view = 'all', search = '', category = '', priority = '', status = '', sort = 'deadline' } = filters;
  let list = applyView(tasks ?? [], view, now);
  const needle = String(search ?? '').trim().toLowerCase();
  list = list.filter((task) => matchesSearch(task, needle));
  if (category) list = list.filter((task) => (task.category || 'Inbox') === category);
  if (priority) list = list.filter((task) => task.priority === priority);
  if (status) {
    if (status === 'active') list = list.filter(isActive);
    else if (status === 'completed') list = list.filter((t) => t.completed);
    else if (status === 'archived') list = list.filter((t) => t.archived);
  }
  return sortTasks(list, sort);
}

export function getDashboardStats(tasks, now = new Date()) {
  const list = tasks ?? [];
  const notArchived = list.filter((t) => !t.archived);
  return {
    total: notArchived.length,
    active: notArchived.filter(isActive).length,
    today: notArchived.filter((t) => isDueToday(t, now)).length,
    upcoming: notArchived.filter((t) => isUpcoming(t, now)).length,
    overdue: notArchived.filter((t) => isOverdue(t, now)).length,
    completed: notArchived.filter((t) => t.completed).length,
    archived: list.filter((t) => t.archived).length,
  };
}

export function nextUpcoming(tasks, now = new Date(), limit = 5) {
  return (tasks ?? [])
    .filter((t) => isActive(t) && t.deadline && Date.parse(t.deadline) >= startOfLocalDay(now).getTime())
    .sort((a, b) => Date.parse(a.deadline) - Date.parse(b.deadline))
    .slice(0, limit);
}

/** Counts shown in the navigation sidebar. */
export function getViewCounts(tasks, now = new Date(), settings = {}) {
  const list = tasks ?? [];
  return {
    inbox: list.filter((t) => isActive(t) && (t.category || 'Inbox') === 'Inbox').length,
    all: list.filter((t) => !t.archived && !t.completed).length,
    today: list.filter((t) => isDueToday(t, now)).length,
    upcoming: list.filter((t) => isUpcoming(t, now)).length,
    overdue: list.filter((t) => isOverdue(t, now)).length,
    completed: list.filter((t) => t.completed && !t.archived).length,
    archived: list.filter((t) => t.archived).length,
    categories: new Set([...(settings.categories ?? []), ...list.map((t) => t.category || 'Inbox')]).size,
  };
}

export function getCategorySummary(tasks) {
  const map = new Map();
  for (const task of tasks ?? []) {
    const name = task.category || 'Inbox';
    const entry = map.get(name) ?? { name, total: 0, active: 0, completed: 0, overdue: 0 };
    entry.total += 1;
    if (task.completed) entry.completed += 1;
    else if (!task.archived) entry.active += 1;
    map.set(name, entry);
  }
  return [...map.values()].sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
}

/** Group tasks (already sorted) by local calendar day of their deadline. */
export function groupByDeadlineDay(tasks, now = new Date()) {
  const groups = [];
  const index = new Map();
  for (const task of tasks ?? []) {
    if (!task.deadline) continue;
    const day = startOfLocalDay(task.deadline);
    const key = `${day.getFullYear()}-${day.getMonth()}-${day.getDate()}`;
    let group = index.get(key);
    if (!group) {
      group = { key, date: day, tasks: [] };
      index.set(key, group);
      groups.push(group);
    }
    group.tasks.push(task);
  }
  return groups.sort((a, b) => a.date - b.date);
}
