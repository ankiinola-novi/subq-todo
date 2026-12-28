import { renderDashboard } from './pages/dashboard.js';
import { renderTaskList } from './pages/taskList.js';
import { renderCategories } from './pages/categories.js';
import { renderSettings } from './pages/settings.js';

const ROUTES = {
  dashboard: (root, context) => renderDashboard(root, context),
  inbox: (root, context) => renderTaskList(root, { ...context, view: 'inbox' }),
  tasks: (root, context) => renderTaskList(root, { ...context, view: 'all' }),
  today: (root, context) => renderTaskList(root, { ...context, view: 'today' }),
  upcoming: (root, context) => renderTaskList(root, { ...context, view: 'upcoming' }),
  overdue: (root, context) => renderTaskList(root, { ...context, view: 'overdue' }),
  completed: (root, context) => renderTaskList(root, { ...context, view: 'completed' }),
  archived: (root, context) => renderTaskList(root, { ...context, view: 'archived' }),
  categories: (root, context) => renderCategories(root, context),
  settings: (root, context) => renderSettings(root, context),
};

export const ROUTE_VIEWS = Object.keys(ROUTES);

export function parseRoute(hash = globalThis.location?.hash ?? '') {
  const raw = String(hash ?? '').replace(/^#\/?/, '');
  const [pathPart, queryPart] = raw.split('?');
  const segments = pathPart.split('/').filter(Boolean);
  const requested = segments[0] || 'dashboard';
  const view = ROUTES[requested] ? requested : 'dashboard';
  const params = Object.fromEntries(new URLSearchParams(queryPart ?? ''));
  if (segments[1]) params.id = segments[1];
  return { view, params };
}

/** Render a route into the main container. */
export async function renderRoute(container, route, context = {}) {
  const render = ROUTES[route.view] ?? ROUTES.dashboard;
  await render(container, { ...context, params: route.params });
}
