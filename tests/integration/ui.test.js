// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest';
import { h } from '../../src/utils/dom.js';
import { taskItem } from '../../src/components/taskItem.js';
import { emptyState } from '../../src/components/emptyState.js';
import { toast } from '../../src/components/toast.js';
import { getThemePreference, setThemePreference } from '../../src/services/theme.js';

if (typeof globalThis.requestAnimationFrame !== 'function') {
  globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 0);
}

const NOW = new Date(2026, 11, 17, 12, 0, 0);

const baseTask = {
  id: 't1',
  title: 'File taxes',
  description: 'Bring the documents',
  notes: '',
  category: 'Finance',
  priority: 'high',
  deadline: new Date(2026, 11, 16, 9, 0).toISOString(),
  completed: false,
  archived: false,
  createdAt: '2026-12-01T10:00:00.000Z',
  updatedAt: '2026-12-01T10:00:00.000Z',
};

beforeEach(() => {
  document.body.innerHTML = '';
  window.localStorage.clear();
});

describe('task item', () => {
  it('renders task details and overdue state', () => {
    const item = taskItem(baseTask, { now: NOW });
    document.body.append(item);
    expect(item.textContent).toContain('File taxes');
    expect(item.textContent).toContain('Bring the documents');
    expect(item.textContent).toContain('Finance');
    expect(item.textContent).toContain('Overdue');
    expect(item.classList.contains('is-overdue')).toBe(true);
  });

  it('wires completion, edit and delete actions', () => {
    const calls = { toggle: 0, edit: 0, delete: 0, archive: 0 };
    const item = taskItem(baseTask, {
      now: NOW,
      onToggle: () => (calls.toggle += 1),
      onEdit: () => (calls.edit += 1),
      onDelete: () => (calls.delete += 1),
      onArchive: () => (calls.archive += 1),
    });
    document.body.append(item);
    item.querySelector('.task-check').click();
    item.querySelector('.task-title').click();
    item.querySelector('[aria-label="Delete task"]').click();
    item.querySelector('[aria-label="Archive task"]').click();
    expect(calls).toEqual({ toggle: 1, edit: 1, delete: 1, archive: 1 });
  });

  it('renders completed tasks as checked', () => {
    const item = taskItem({ ...baseTask, completed: true, completedAt: NOW.toISOString() }, { now: NOW });
    expect(item.classList.contains('is-completed')).toBe(true);
    expect(item.querySelector('.task-check').classList.contains('is-checked')).toBe(true);
    expect(item.textContent).not.toContain('Overdue');
  });

  it('shows reminder counts', () => {
    const item = taskItem(baseTask, { now: NOW, reminderCount: 3 });
    expect(item.textContent).toContain('3 reminders');
  });
});

describe('empty state', () => {
  it('renders a title, message and action', () => {
    const action = h('button', { class: 'button primary' }, 'Create');
    const el = emptyState({ iconName: 'inbox', title: 'Nothing here', message: 'Add something', action });
    document.body.append(el);
    expect(el.textContent).toContain('Nothing here');
    expect(el.textContent).toContain('Add something');
    expect(el.querySelector('button').textContent).toBe('Create');
  });
});

describe('toasts', () => {
  it('announces and auto-removes', async () => {
    const root = h('div', { id: 'toast-root' });
    document.body.append(root);
    const dismiss = toast('Saved locally', { type: 'success', duration: 10 });
    const toastEl = root.querySelector('.toast');
    expect(toastEl).toBeTruthy();
    expect(toastEl.textContent).toContain('Saved locally');
    expect(toastEl.classList.contains('toast-success')).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 20));
    dismiss();
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(root.querySelector('.toast')).toBeNull();
  });
});

describe('theme persistence', () => {
  it('stores the preference and applies it to the document', () => {
    setThemePreference('dark');
    expect(getThemePreference()).toBe('dark');
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(window.localStorage.getItem('subq-theme')).toBe('dark');
    setThemePreference('light');
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(window.localStorage.getItem('subq-theme')).toBe('light');  });

  it('falls back to system for invalid stored values', () => {
    window.localStorage.setItem('subq-theme', 'neon');
    expect(getThemePreference()).toBe('system');
  });
});
