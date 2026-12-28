import { h, mount } from '../utils/dom.js';
import { icon } from '../components/icons.js';
import { emptyState } from '../components/emptyState.js';
import { toast } from '../components/toast.js';
import { listTasks } from '../database/tasks.js';
import { addCategory, getSettings, removeCategory } from '../database/settings.js';
import { getCategorySummary } from '../domain/taskQuery.js';
import { navigate } from '../services/navigation.js';

const TONES = ['violet', 'indigo', 'teal', 'amber', 'rose', 'sky'];

function toneFor(name) {
  let hash = 0;
  for (const char of String(name)) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return TONES[hash % TONES.length];
}

export async function renderCategories(root) {
  const [tasks, settings] = await Promise.all([listTasks(), getSettings()]);
  const summary = getCategorySummary(tasks);
  const byName = new Map(summary.map((entry) => [entry.name, entry]));
  const names = [...new Set([...(settings.categories ?? []), ...summary.map((entry) => entry.name)])].sort((a, b) => a.localeCompare(b));

  const newCategoryInput = h('input', {
    class: 'input',
    type: 'text',
    maxLength: 60,
    placeholder: 'New category name',
    'aria-label': 'New category name',
  });

  const addForm = h(
    'form',
    {
      class: 'inline-form',
      onSubmit: async (event) => {
        event.preventDefault();
        const name = newCategoryInput.value.trim();
        if (!name) return;
        await addCategory(name);
        toast(`Category "${name}" added`, { type: 'success' });
        await renderCategories(root);
      },
    },
    newCategoryInput,
    h('button', { class: 'button primary small', type: 'submit' }, h('span', { html: icon('plus', 15) }), 'Add category'),
  );

  const cards = names.map((name) => {
    const entry = byName.get(name) ?? { total: 0, active: 0, completed: 0 };
    const percent = entry.total ? Math.round((entry.completed / entry.total) * 100) : 0;
    return h(
      'article',
      { class: `category-card tone-${toneFor(name)}` },
      h(
        'div',
        { class: 'category-card-head' },
        h('span', { class: 'category-icon', html: icon('tag', 18) }),
        h('h3', { class: 'category-name' }, name),
        h(
          'button',
          {
            class: 'icon-button tiny',
            type: 'button',
            title: 'Remove from category list',
            'aria-label': `Remove category ${name} from the list`,
            onClick: async () => {
              await removeCategory(name);
              toast(`Category "${name}" removed from the list. Tasks keep their label.`);
              await renderCategories(root);
            },
          },
          h('span', { html: icon('close', 13) }),
        ),
      ),
      h('p', { class: 'category-counts' }, h('strong', {}, String(entry.active)), ' active · ', h('strong', {}, String(entry.completed)), ' completed'),
      h('div', { class: 'progress-track', role: 'progressbar', 'aria-valuenow': percent, 'aria-valuemin': 0, 'aria-valuemax': 100 }, h('div', { class: 'progress-fill', style: { width: `${percent}%` } })),
      h(
        'button',
        { class: 'button ghost small category-open', type: 'button', onClick: () => navigate(`/tasks?category=${encodeURIComponent(name)}`) },
        entry.total ? `View ${entry.total} task${entry.total === 1 ? '' : 's'}` : 'No tasks yet',
        h('span', { html: icon('arrow-right', 14) }),
      ),
    );
  });

  mount(
    root,
    h(
      'div',
      { class: 'page categories-page' },
      h(
        'header',
        { class: 'page-header' },
        h('div', {}, h('p', { class: 'eyebrow' }, 'Organize'), h('h1', { class: 'page-title' }, 'Categories'), h('p', { class: 'page-subtitle' }, 'Group tasks by context. Categories are just labels stored on this device.')),
        addForm,
      ),
      cards.length ? h('div', { class: 'category-grid' }, ...cards) : emptyState({ iconName: 'tag', title: 'No categories yet', message: 'Add one above, or create a task with a category.', action: addForm }),
    ),
  );
}
