/* Subq Todo service worker: app-shell precache + asset runtime cache. */
const CACHE = 'subq-todo-v2';

const ASSETS = [
  './',
  './index.html',
  './manifest.json',
  './src/app.js',
  './src/router.js',
  './src/styles/main.css',
  './src/database/db.js',
  './src/database/tasks.js',
  './src/database/backups.js',
  './src/database/settings.js',
  './src/services/cloud.js',
  './src/services/sync.js',
  './src/services/reminders.js',
  './src/services/taskService.js',
  './src/services/events.js',
  './src/services/theme.js',
  './src/services/navigation.js',
  './src/domain/reminderPlan.js',
  './src/domain/taskQuery.js',
  './src/domain/backup.js',
  './src/domain/syncQueue.js',
  './src/domain/validation.js',
  './src/components/icons.js',
  './src/components/toast.js',
  './src/components/modal.js',
  './src/components/emptyState.js',
  './src/components/taskItem.js',
  './src/components/taskModal.js',
  './src/pages/dashboard.js',
  './src/pages/taskList.js',
  './src/pages/categories.js',
  './src/pages/settings.js',
  './src/utils/date.js',
  './src/utils/dom.js',
  './src/utils/id.js',
  './src/utils/logger.js',
  './assets/icons/icon.svg',
  './assets/icons/icon-192.png',
  './assets/icons/icon-512.png',
  './assets/icons/icon-maskable-512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(ASSETS))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          const copy = response.clone();
          caches.open(CACHE).then((cache) => cache.put(request, copy));
          return response;
        })
        .catch(() => caches.match(request).then((cached) => cached || caches.match('./index.html'))),
    );
    return;
  }

  // Only cache static app assets. Never cache arbitrary same-origin URLs
  // (e.g. exported backups or user-provided data) to avoid keeping private
  // information in the browser's HTTP cache.
  const isAsset = url.pathname.startsWith('/src/') || url.pathname.startsWith('/assets/') || url.pathname === '/manifest.json';
  if (!isAsset) {
    event.respondWith(fetch(request));
    return;
  }

  event.respondWith(
    caches.match(request).then((cached) => {
      const network = fetch(request)
        .then((response) => {
          if (response.ok && response.type === 'basic') {
            const copy = response.clone();
            caches.open(CACHE).then((cache) => cache.put(request, copy));
          }
          return response;
        })
        .catch(() => cached);
      return cached || network;
    }),
  );
});

self.addEventListener('message', (event) => {
  if (event.data === 'SKIP_WAITING') self.skipWaiting();
});
