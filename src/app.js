/**
 * Application shell: sidebar navigation, top bar, routing, online/offline
 * handling, service worker registration and background maintenance.
 */
import { openDatabase } from './database/db.js';
import { setSetting } from './database/settings.js';
import { applyTheme, getThemePreference, setThemePreference, watchSystemTheme } from './services/theme.js';
import { parseRoute, renderRoute } from './router.js';
import { navigate } from './services/navigation.js';
import { h, mount } from './utils/dom.js';
import { icon } from './components/icons.js';
import { openTaskModal } from './components/taskModal.js';
import { toast } from './components/toast.js';
import { on } from './services/events.js';
import { ensureQueueConsistency, reconcileAllTasks } from './services/reminders.js';
import { getQueueCounts, isOnline, processQueue } from './services/sync.js';
import { maybeAutoBackup } from './database/backups.js';
import { logError } from './utils/logger.js';

const NAV_GROUPS = [
  {
    label: 'Workspace',
    items: [
      { path: '/dashboard', label: 'Dashboard', iconName: 'dashboard' },
      { path: '/tasks', label: 'All tasks', iconName: 'tasks' },
      { path: '/today', label: 'Today', iconName: 'today' },
      { path: '/upcoming', label: 'Upcoming', iconName: 'upcoming' },
      { path: '/overdue', label: 'Overdue', iconName: 'overdue' },
    ],
  },
  {
    label: 'Library',
    items: [
      { path: '/completed', label: 'Completed', iconName: 'completed' },
      { path: '/archived', label: 'Archived', iconName: 'archive' },
      { path: '/categories', label: 'Categories', iconName: 'tag' },
    ],
  },
  {
    label: 'System',
    items: [{ path: '/settings', label: 'Settings', iconName: 'settings' }],
  },
];

const VIEW_LABELS = {
  dashboard: 'Dashboard',
  tasks: 'All tasks',
  today: 'Today',
  upcoming: 'Upcoming',
  overdue: 'Overdue',
  completed: 'Completed',
  archived: 'Archived',
  categories: 'Categories',
  settings: 'Settings',
};

let renderToken = 0;
let queueBadgeTimer = null;

/* ------------------------------------------------------------------ */
/* Shell                                                               */
/* ------------------------------------------------------------------ */

function navLink(item) {
  return h(
    'a',
    { class: 'nav-link', href: `#${item.path}`, dataset: { path: item.path } },
    h('span', { class: 'nav-icon', html: icon(item.iconName, 17) }),
    h('span', { class: 'nav-label' }, item.label),
  );
}

function themeButton() {
  const button = h('button', { class: 'theme-toggle', type: 'button' });
  const paint = () => {
    const isDark = document.documentElement.dataset.theme === 'dark';
    mount(button, h('span', { html: icon(isDark ? 'sun' : 'moon', 16) }), h('span', {}, isDark ? 'Light mode' : 'Dark mode'));
    button.setAttribute('aria-label', isDark ? 'Switch to light theme' : 'Switch to dark theme');
  };
  button.addEventListener('click', async () => {
    const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    setThemePreference(next);
    try {
      await setSetting('theme', next);
    } catch (error) {
      logError('app.theme', error);
    }
    paint();
  });
  paint();
  button.paint = paint;
  return button;
}

function buildSidebar() {
  const sidebar = document.getElementById('sidebar');
  const brand = h(
    'a',
    { class: 'brand', href: '#/dashboard', 'aria-label': 'Subq Todo home' },
    h('span', { class: 'brand-mark', html: icon('check', 20) }),
    h('span', { class: 'brand-text' }, h('strong', {}, 'Subq'), h('span', {}, 'Todo')),
  );

  const nav = h(
    'nav',
    { class: 'sidebar-nav' },
    ...NAV_GROUPS.map((group) =>
      h(
        'div',
        { class: 'nav-group' },
        h('p', { class: 'nav-group-label' }, group.label),
        ...group.items.map(navLink),
      ),
    ),
  );

  const connectivity = h('span', { class: 'connectivity' });
  const footer = h(
    'div',
    { class: 'sidebar-footer' },
    themeButton(),
    h('div', { class: 'sidebar-status' }, connectivity),
    h('p', { class: 'sidebar-note' }, 'Local-first · IndexedDB'),
  );

  mount(sidebar, brand, nav, footer);
}

function buildTopbar() {
  const topbar = document.getElementById('topbar');
  const title = h('span', { class: 'topbar-title' });
  const syncChip = h(
    'button',
    {
      class: 'status-chip',
      type: 'button',
      title: 'Open synchronization settings',
      onClick: () => navigate('/settings'),
    },
    h('span', { class: 'status-dot', 'aria-hidden': 'true' }),
    h('span', { class: 'status-chip-label' }, 'Local'),
  );
  const menuButton = h(
    'button',
    { class: 'icon-button menu-button', type: 'button', 'aria-label': 'Open navigation', onClick: () => toggleDrawer(true) },
    h('span', { html: icon('menu', 20) }),
  );
  const addButton = h(
    'button',
    { class: 'button primary small topbar-add', type: 'button', onClick: () => openTaskModal({ onSaved: () => renderCurrentRoute() }) },
    h('span', { html: icon('plus', 15) }),
    h('span', { class: 'topbar-add-label' }, 'New task'),
  );
  mount(topbar, menuButton, title, h('div', { class: 'topbar-actions' }, syncChip, addButton));
  return { title, syncChip };
}

let topbarRefs = null;
let sidebarRefs = null;

function toggleDrawer(force) {
  const sidebar = document.getElementById('sidebar');
  const scrim = document.getElementById('sidebar-scrim');
  const open = force ?? !sidebar.classList.contains('is-open');
  sidebar.classList.toggle('is-open', open);
  if (scrim) scrim.hidden = !open;
  document.body.classList.toggle('drawer-open', open);
}

function updateActiveNav(view) {
  for (const link of document.querySelectorAll('.nav-link')) {
    const path = link.dataset.path?.replace(/^\//, '');
    const active = path === view || (view === 'dashboard' && path === 'dashboard');
    link.classList.toggle('is-active', Boolean(active));
    if (active) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
}

function updateTopbar(view) {
  if (!topbarRefs) return;
  topbarRefs.title.textContent = VIEW_LABELS[view] ?? 'Subq Todo';
}

function updateConnectivity() {
  for (const el of document.querySelectorAll('.connectivity')) {
    mount(el, h('span', { class: `status-dot ${isOnline() ? 'online' : 'offline'}` }), isOnline() ? 'Online' : 'Offline');
  }
  if (topbarRefs?.syncChip) {
    const chip = topbarRefs.syncChip;
    chip.classList.toggle('is-offline', !isOnline());
    chip.querySelector('.status-chip-label').textContent = isOnline() ? 'Online' : 'Offline';
  }
}

async function updateQueueBadge() {
  if (!topbarRefs?.syncChip) return;
  try {
    const counts = await getQueueCounts();
    const chip = topbarRefs.syncChip;
    const label = chip.querySelector('.status-chip-label');
    if (!isOnline()) label.textContent = 'Offline';
    else if (counts.failed) label.textContent = `${counts.failed} sync failed`;
    else if (counts.pending) label.textContent = `${counts.pending} queued`;
    else label.textContent = 'Synced';
  } catch (error) {
    logError('app.queueBadge', error);
  }
}

function scheduleQueueBadge() {
  clearTimeout(queueBadgeTimer);
  queueBadgeTimer = setTimeout(() => updateQueueBadge(), 150);
}

/* ------------------------------------------------------------------ */
/* Routing                                                             */
/* ------------------------------------------------------------------ */

async function renderCurrentRoute() {
  const route = parseRoute();
  const token = ++renderToken;
  updateActiveNav(route.view);
  updateTopbar(route.view);
  toggleDrawer(false);
  const main = document.getElementById('main');
  try {
    await renderRoute(main, route, { refresh: renderCurrentRoute, navigate });
    if (token !== renderToken) return;
    main.classList.remove('page-enter');
    // Force a reflow so the animation restarts for each navigation.
    void main.offsetWidth;
    main.classList.add('page-enter');
    main.scrollTop = 0;
    window.scrollTo({ top: 0, behavior: 'instant' });
    document.title = `${VIEW_LABELS[route.view] ?? 'Dashboard'} · Subq Todo`;
    scheduleQueueBadge();
  } catch (error) {
    if (token !== renderToken) return;
    logError('app.route', error);
    mount(
      main,
      h(
        'div',
        { class: 'page' },
        h(
          'div',
          { class: 'fatal-card' },
          h('span', { class: 'fatal-icon', html: icon('alert', 26) }),
          h('h1', {}, 'Something went wrong'),
          h('p', {}, error?.message ?? 'Unknown error.'),
          h('button', { class: 'button primary', type: 'button', onClick: () => renderCurrentRoute() }, 'Try again'),
        ),
      ),
    );
  }
}

/* ------------------------------------------------------------------ */
/* Background work                                                     */
/* ------------------------------------------------------------------ */

async function runMaintenance() {
  try {
    await ensureQueueConsistency();
    await reconcileAllTasks();
    if (isOnline()) await processQueue();
    await maybeAutoBackup();
  } catch (error) {
    logError('app.maintenance', error);
  } finally {
    scheduleQueueBadge();
  }
}

function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  if (location.protocol === 'file:') return;
  const register = () => {
    navigator.serviceWorker.register('./sw.js').catch((error) => logError('app.serviceWorker', error));
  };
  // init() is async; the load event may already have fired by now.
  if (document.readyState === 'complete') register();
  else window.addEventListener('load', register, { once: true });
}

/* ------------------------------------------------------------------ */
/* Boot                                                                */
/* ------------------------------------------------------------------ */

async function init() {
  applyTheme(getThemePreference());
  watchSystemTheme(() => {
    if (getThemePreference() === 'system') {
      applyTheme('system');
      document.querySelector('.theme-toggle')?.paint?.();
    }
  });

  buildSidebar();
  topbarRefs = buildTopbar();
  updateConnectivity();

  document.getElementById('sidebar-scrim')?.addEventListener('click', () => toggleDrawer(false));
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') toggleDrawer(false);
  });
  document.getElementById('sidebar')?.addEventListener('click', (event) => {
    if (event.target.closest('.nav-link')) toggleDrawer(false);
  });

  window.addEventListener('hashchange', renderCurrentRoute);
  window.addEventListener('online', async () => {
    updateConnectivity();
    toast('Back online. Syncing reminders…');
    await processQueue();
    scheduleQueueBadge();
  });
  window.addEventListener('offline', () => {
    updateConnectivity();
    toast('You are offline. Changes are saved locally and queued.', { type: 'warning' });
  });
  on('sync-queue-changed', scheduleQueueBadge);
  on('sync-status', scheduleQueueBadge);
  on('tasks-changed', () => {
    if (!isOnline()) return;
    processQueue().catch((error) => logError('app.syncAfterChange', error));
  });

  try {
    await openDatabase();
  } catch (error) {
    logError('app.database', error);
    mount(
      document.getElementById('main'),
      h(
        'div',
        { class: 'page' },
        h(
          'div',
          { class: 'fatal-card' },
          h('span', { class: 'fatal-icon', html: icon('database', 26) }),
          h('h1', {}, 'Local storage unavailable'),
          h('p', {}, error?.message ?? 'IndexedDB could not be opened.'),
          h('p', { class: 'field-hint' }, 'Private browsing modes and blocked site data can prevent local storage. Allow site data and reload.'),
          h('button', { class: 'button primary', type: 'button', onClick: () => location.reload() }, 'Reload'),
        ),
      ),
    );
    return;
  }

  await renderCurrentRoute();
  registerServiceWorker();
  runMaintenance();
  setInterval(() => {
    maybeAutoBackup().catch((error) => logError('app.autoBackup', error));
  }, 5 * 60 * 1000);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && isOnline()) processQueue().catch((error) => logError('app.sync', error));
  });
}

init();
