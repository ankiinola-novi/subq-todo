/**
 * Application shell: sidebar navigation, top bar, routing, online/offline
 * handling, service worker registration and background maintenance.
 */
import { openDatabase } from './database/db.js';
import { listTasks } from './database/tasks.js';
import { getSettings, setSetting } from './database/settings.js';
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
import { getViewCounts } from './domain/taskQuery.js';
import { logError } from './utils/logger.js';

const NAV_GROUPS = [
  {
    label: 'Workspace',
    items: [
      { path: '/dashboard', label: 'Dashboard', iconName: 'dashboard' },
      { path: '/inbox', label: 'Inbox', iconName: 'inbox', count: 'inbox' },
      { path: '/today', label: 'Today', iconName: 'today', count: 'today' },
      { path: '/upcoming', label: 'Upcoming', iconName: 'upcoming', count: 'upcoming' },
      { path: '/overdue', label: 'Overdue', iconName: 'overdue', count: 'overdue', tone: 'danger' },
    ],
  },
  {
    label: 'Library',
    items: [
      { path: '/tasks', label: 'All tasks', iconName: 'tasks' },
      { path: '/completed', label: 'Completed', iconName: 'completed', count: 'completed' },
      { path: '/archived', label: 'Archived', iconName: 'archive', count: 'archived' },
      { path: '/categories', label: 'Categories', iconName: 'tag', count: 'categories' },
    ],
  },
  {
    label: 'System',
    items: [{ path: '/settings', label: 'Settings', iconName: 'settings' }],
  },
];

const VIEW_LABELS = {
  dashboard: 'Dashboard',
  inbox: 'Inbox',
  tasks: 'All tasks',
  today: 'Today',
  upcoming: 'Upcoming',
  overdue: 'Overdue',
  completed: 'Completed',
  archived: 'Archived',
  categories: 'Categories',
  settings: 'Settings',
};

const COLLAPSE_KEY = 'subq-sidebar-collapsed';

let renderToken = 0;
let queueBadgeTimer = null;

function isCollapsed() {
  try {
    return localStorage.getItem(COLLAPSE_KEY) === '1';
  } catch {
    return false;
  }
}

function applyCollapse(collapsed) {
  document.body.classList.toggle('sidebar-collapsed', collapsed);
  const button = document.querySelector('.sidebar-collapse');
  if (button) {
    button.setAttribute('aria-expanded', String(!collapsed));
    button.setAttribute('aria-label', collapsed ? 'Expand sidebar' : 'Collapse sidebar');
    mount(button, h('span', { html: icon(collapsed ? 'chevron-right' : 'chevron-left', 16) }));
  }
}

function toggleSidebarCollapse() {
  const next = !isCollapsed();
  try {
    localStorage.setItem(COLLAPSE_KEY, next ? '1' : '0');
  } catch {
    /* ignore storage errors */
  }
  applyCollapse(next);
}

/* ------------------------------------------------------------------ */
/* Shell                                                               */
/* ------------------------------------------------------------------ */

function navLink(item) {
  return h(
    'a',
    {
      class: 'nav-link',
      href: `#${item.path}`,
      dataset: { path: item.path },
      title: item.label,
    },
    h('span', { class: 'nav-icon', html: icon(item.iconName, 18) }),
    h('span', { class: 'nav-label' }, item.label),
    item.count ? h('span', { class: `nav-count ${item.tone ? `tone-${item.tone}` : ''}`.trim(), dataset: { count: item.count }, hidden: true }) : null,
  );
}

function themeButton() {
  const button = h('button', { class: 'theme-toggle', type: 'button' });
  const paint = () => {
    const isDark = document.documentElement.dataset.theme === 'dark';
    mount(button, h('span', { html: icon(isDark ? 'sun' : 'moon', 16) }), h('span', { class: 'theme-toggle-label' }, isDark ? 'Light mode' : 'Dark mode'));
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

  const quickAdd = h(
    'button',
    {
      class: 'sidebar-quick-add',
      type: 'button',
      title: 'New task',
      'aria-label': 'New task',
      onClick: () => openTaskModal({ onSaved: () => renderCurrentRoute() }),
    },
    h('span', { html: icon('plus', 17) }),
    h('span', { class: 'sidebar-quick-add-label' }, 'New task'),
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
  const collapseButton = h(
    'button',
    { class: 'icon-button sidebar-collapse', type: 'button', onClick: toggleSidebarCollapse },
    h('span', { html: icon('chevron-left', 16) }),
  );
  const footer = h(
    'div',
    { class: 'sidebar-footer' },
    themeButton(),
    h('div', { class: 'sidebar-status' }, connectivity, collapseButton),
    h('p', { class: 'sidebar-note' }, 'Local-first · Private by design'),
  );

  mount(sidebar, h('div', { class: 'sidebar-top' }, brand, quickAdd), nav, footer);
  applyCollapse(isCollapsed());
}

async function refreshNavCounts() {
  try {
    const [tasks, settings] = await Promise.all([listTasks(), getSettings()]);
    const counts = getViewCounts(tasks, new Date(), settings);
    for (const el of document.querySelectorAll('.nav-count')) {
      const value = counts[el.dataset.count] ?? 0;
      el.textContent = String(value);
      el.hidden = value === 0;
    }
  } catch (error) {
    logError('app.navCounts', error);
  }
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
    const active = path === view;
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
    mount(
      el,
      h('span', { class: `status-dot ${isOnline() ? 'online' : 'offline'}` }),
      h('span', { class: 'connectivity-label' }, isOnline() ? 'Online' : 'Offline'),
    );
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
    chip.classList.toggle('is-warning', !isOnline() || counts.failed > 0);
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
  refreshNavCounts();
  const main = document.getElementById('main');
  try {
    await renderRoute(main, route, { refresh: renderCurrentRoute, navigate });
    if (token !== renderToken) return;
    main.classList.remove('page-enter');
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

function isDesktopApp() {
  return Boolean(
    globalThis.__TAURI_INTERNALS__ ||
      globalThis.__TAURI__ ||
      location.protocol === 'tauri:' ||
      location.hostname === 'tauri.localhost',
  );
}

function registerServiceWorker() {
  // Desktop builds bundle the frontend locally, so offline works natively and
  // no service worker is needed (Tauri's custom protocol does not support them).
  if (isDesktopApp()) return;
  if (!('serviceWorker' in navigator)) return;
  if (location.protocol === 'file:') return;
  const register = () => {
    navigator.serviceWorker.register('./sw.js').catch((error) => logError('app.serviceWorker', error));
  };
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
    refreshNavCounts();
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
