import { describe, it, expect } from 'vitest';
import {
  filterTasks,
  getCategorySummary,
  getDashboardStats,
  getViewCounts,
  groupByDeadlineDay,
  isDueToday,
  isOverdue,
  isUpcoming,
  sortTasks,
} from '../../src/domain/taskQuery.js';

// Local-time dates so the tests pass in any timezone.
const NOW = new Date(2026, 11, 17, 12, 0, 0);

function task(overrides = {}) {
  return {
    id: 't1',
    title: 'Write report',
    description: '',
    notes: '',
    category: 'Work',
    priority: 'medium',
    deadline: null,
    completed: false,
    archived: false,
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-01T10:00:00.000Z',
    ...overrides,
  };
}

const at = (dayOffset, hour = 12) => new Date(2026, 11, 17 + dayOffset, hour, 0, 0).toISOString();

describe('task predicates', () => {
  it('detects overdue active tasks only', () => {
    expect(isOverdue(task({ deadline: at(-1) }), NOW)).toBe(true);
    expect(isOverdue(task({ deadline: at(1) }), NOW)).toBe(false);
    expect(isOverdue(task({ deadline: at(-1), completed: true }), NOW)).toBe(false);
    expect(isOverdue(task({ deadline: at(-1), archived: true }), NOW)).toBe(false);
    expect(isOverdue(task({ deadline: null }), NOW)).toBe(false);
  });

  it('detects today and upcoming by local day', () => {
    expect(isDueToday(task({ deadline: at(0) }), NOW)).toBe(true);
    expect(isDueToday(task({ deadline: at(0, 9) }), NOW)).toBe(false); // overdue earlier today
    expect(isDueToday(task({ deadline: at(0), completed: true }), NOW)).toBe(false);
    expect(isUpcoming(task({ deadline: at(1) }), NOW)).toBe(true);
    expect(isUpcoming(task({ deadline: at(0, 23) }), NOW)).toBe(false);
    expect(isUpcoming(task({ deadline: at(-1) }), NOW)).toBe(false);
  });
});

describe('filterTasks', () => {
  const tasks = [
    task({ id: 'a', title: 'Ship the report', category: 'Work', priority: 'high', deadline: at(1) }),
    task({ id: 'b', title: 'Buy milk', category: 'Errands', priority: 'low', deadline: at(0, 18) }),
    task({ id: 'f', title: 'Morning thing', category: 'Work', priority: 'low', deadline: at(0, 9) }),
    task({ id: 'c', title: 'Old thing', category: 'Work', priority: 'medium', deadline: at(-2) }),
    task({ id: 'd', title: 'Done thing', category: 'Work', priority: 'high', completed: true }),
    task({ id: 'e', title: 'Archived thing', category: 'Personal', archived: true }),
  ];

  it('defaults to all non-archived tasks', () => {
    expect(filterTasks(tasks, {}, NOW).map((t) => t.id).sort()).toEqual(['a', 'b', 'c', 'd', 'f']);
  });

  it('filters by view', () => {
    expect(filterTasks([...tasks, task({ id: 'g', title: 'Unsorted', category: 'Inbox' })], { view: 'inbox' }, NOW).map((t) => t.id)).toEqual(['g']);
    expect(filterTasks(tasks, { view: 'today' }, NOW).map((t) => t.id)).toEqual(['b']);
    expect(filterTasks(tasks, { view: 'upcoming' }, NOW).map((t) => t.id)).toEqual(['a']);
    expect(filterTasks(tasks, { view: 'overdue' }, NOW).map((t) => t.id)).toEqual(['c', 'f']);
    expect(filterTasks(tasks, { view: 'completed' }, NOW).map((t) => t.id)).toEqual(['d']);
    expect(filterTasks(tasks, { view: 'archived' }, NOW).map((t) => t.id)).toEqual(['e']);
  });

  it('searches title, description, notes and category', () => {
    expect(filterTasks(tasks, { search: 'milk' }, NOW).map((t) => t.id)).toEqual(['b']);
    expect(filterTasks(tasks, { search: 'work' }, NOW).map((t) => t.id).sort()).toEqual(['a', 'c', 'd', 'f']);
    expect(filterTasks(tasks, { search: 'nothing-matches' }, NOW)).toEqual([]);
  });

  it('filters by category, priority and status', () => {
    expect(filterTasks(tasks, { category: 'Work' }, NOW).map((t) => t.id).sort()).toEqual(['a', 'c', 'd', 'f']);
    expect(filterTasks(tasks, { priority: 'high' }, NOW).map((t) => t.id).sort()).toEqual(['a', 'd']);
    expect(filterTasks(tasks, { priority: 'low' }, NOW).map((t) => t.id).sort()).toEqual(['b', 'f']);
    expect(filterTasks(tasks, { status: 'completed' }, NOW).map((t) => t.id)).toEqual(['d']);
    expect(filterTasks(tasks, { status: 'active' }, NOW).map((t) => t.id).sort()).toEqual(['a', 'b', 'c', 'f']);
  });

  it('sorts by deadline with undated tasks last', () => {
    const sorted = filterTasks([task({ id: 'none' }), task({ id: 'later', deadline: at(3) }), task({ id: 'soon', deadline: at(1) })], { sort: 'deadline' }, NOW);
    expect(sorted.map((t) => t.id)).toEqual(['soon', 'later', 'none']);
  });

  it('sorts by priority and title', () => {
    expect(sortTasks(tasks, 'priority').slice(0, 2).map((t) => t.priority)).toEqual(['high', 'high']);
    expect(sortTasks(tasks, 'title')[0].title).toBe('Archived thing');
  });
});

describe('dashboard stats and categories', () => {
  const tasks = [
    task({ id: 'a', deadline: at(0) }),
    task({ id: 'b', deadline: at(1) }),
    task({ id: 'c', deadline: at(-1) }),
    task({ id: 'd', completed: true }),
    task({ id: 'e', archived: true, category: 'Personal' }),
  ];

  it('counts the dashboard buckets', () => {
    const stats = getDashboardStats(tasks, NOW);
    expect(stats.total).toBe(4);
    expect(stats.today).toBe(1);
    expect(stats.upcoming).toBe(1);
    expect(stats.overdue).toBe(1);
    expect(stats.completed).toBe(1);
    expect(stats.archived).toBe(1);
  });

  it('summarizes categories', () => {
    const summary = getCategorySummary(tasks);
    expect(summary.find((entry) => entry.name === 'Work')).toMatchObject({ total: 4, completed: 1 });
    expect(summary.find((entry) => entry.name === 'Personal')).toMatchObject({ total: 1, active: 0 });
  });

  it('computes sidebar counts', () => {
    const counts = getViewCounts(tasks, NOW, { categories: ['Work'] });
    expect(counts).toMatchObject({ inbox: 0, all: 3, today: 1, upcoming: 1, overdue: 1, completed: 1, archived: 1, categories: 2 });
  });

  it('groups by local deadline day', () => {
    const groups = groupByDeadlineDay(tasks, NOW);
    expect(groups).toHaveLength(3);
    expect(groups[0].tasks.map((t) => t.id)).toEqual(['c']);
  });
});
