/**
 * IndexedDB wrapper.
 *
 * One database holds the entire local application state:
 *   tasks       - the complete task records (the only place they exist)
 *   reminders   - local reminder records and their cloud lifecycle
 *   syncQueue   - outbound reminder operations waiting for the cloud
 *   settings    - preferences and cloud connection configuration
 *   backups     - automatic local snapshots
 *
 * Nothing here is sent anywhere; only reminder metadata leaves the device,
 * and only through services/sync.js.
 */

const DEFAULT_DB_NAME = 'subq-todo';
export const DB_VERSION = 1;

let dbName = DEFAULT_DB_NAME;
let dbPromise = null;

/** Test hook: point the app at an isolated database. */
export function configureDatabase({ name } = {}) {
  if (name && name !== dbName) {
    dbName = name;
    dbPromise = null;
  }
}

export function getDatabaseName() {
  return dbName;
}

export function openDatabase() {
  if (dbPromise) return dbPromise;
  if (!globalThis.indexedDB) {
    return Promise.reject(new Error('IndexedDB is not available. Local persistence cannot work in this browser.'));
  }
  dbPromise = new Promise((resolve, reject) => {
    const request = globalThis.indexedDB.open(dbName, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains('tasks')) {
        const tasks = db.createObjectStore('tasks', { keyPath: 'id' });
        tasks.createIndex('by_deadline', 'deadline');
        tasks.createIndex('by_category', 'category');
        tasks.createIndex('by_updatedAt', 'updatedAt');
      }
      if (!db.objectStoreNames.contains('reminders')) {
        const reminders = db.createObjectStore('reminders', { keyPath: 'id' });
        reminders.createIndex('by_taskId', 'taskId');
        reminders.createIndex('by_taskRef', 'taskRef');
        reminders.createIndex('by_status', 'status');
        reminders.createIndex('by_fireAt', 'fireAt');
        reminders.createIndex('by_cloudId', 'cloudId');
      }
      if (!db.objectStoreNames.contains('syncQueue')) {
        const queue = db.createObjectStore('syncQueue', { keyPath: 'id' });
        queue.createIndex('by_cloudId', 'cloudId');
        queue.createIndex('by_taskRef', 'taskRef');
      }
      if (!db.objectStoreNames.contains('settings')) {
        db.createObjectStore('settings', { keyPath: 'key' });
      }
      if (!db.objectStoreNames.contains('backups')) {
        const backups = db.createObjectStore('backups', { keyPath: 'id' });
        backups.createIndex('by_createdAt', 'createdAt');
      }
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      resolve(db);
    };
    request.onerror = () => {
      dbPromise = null;
      reject(request.error ?? new Error('Could not open the local database.'));
    };
    request.onblocked = () => {
      // Another tab holds an old version open; it will be closed on versionchange.
    };
  });
  return dbPromise;
}

export function requestAsPromise(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed.'));
  });
}

/**
 * Run `fn(stores, tx)` inside a single IndexedDB transaction and resolve when
 * it commits. `fn` must only await IndexedDB requests from this transaction;
 * awaiting anything else can let the transaction auto-commit.
 */
export async function withTransaction(storeNames, mode, fn) {
  const db = await openDatabase();
  const names = Array.isArray(storeNames) ? storeNames : [storeNames];
  return new Promise((resolve, reject) => {
    let tx;
    try {
      tx = db.transaction(names, mode);
    } catch (error) {
      reject(error);
      return;
    }
    const stores = {};
    for (const name of names) stores[name] = tx.objectStore(name);
    let result;
    let settled = false;
    tx.oncomplete = () => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    tx.onerror = () => {
      if (settled) return;
      settled = true;
      reject(tx.error ?? new Error('Transaction failed.'));
    };
    tx.onabort = () => {
      if (settled) return;
      settled = true;
      reject(tx.error ?? new Error('Transaction aborted.'));
    };
    Promise.resolve()
      .then(() => fn(stores, tx))
      .then((value) => {
        result = value;
      })
      .catch((error) => {
        if (settled) return;
        settled = true;
        try {
          tx.abort();
        } catch {
          /* already finished */
        }
        reject(error);
      });
  });
}

export async function get(storeName, key) {
  return withTransaction([storeName], 'readonly', (stores) => requestAsPromise(stores[storeName].get(key)));
}

export async function getAll(storeName) {
  return withTransaction([storeName], 'readonly', (stores) => requestAsPromise(stores[storeName].getAll()));
}

export async function getAllByIndex(storeName, indexName, query) {
  return withTransaction([storeName], 'readonly', (stores) =>
    requestAsPromise(stores[storeName].index(indexName).getAll(query)),
  );
}

export async function put(storeName, value) {
  return withTransaction([storeName], 'readwrite', (stores) => requestAsPromise(stores[storeName].put(value)));
}

export async function del(storeName, key) {
  return withTransaction([storeName], 'readwrite', (stores) => requestAsPromise(stores[storeName].delete(key)));
}

export async function count(storeName) {
  return withTransaction([storeName], 'readonly', (stores) => requestAsPromise(stores[storeName].count()));
}

export async function clearStore(storeName) {
  return withTransaction([storeName], 'readwrite', (stores) => requestAsPromise(stores[storeName].clear()));
}

export async function clearStores(storeNames) {
  return withTransaction(storeNames, 'readwrite', async (stores) => {
    for (const name of storeNames) await requestAsPromise(stores[name].clear());
  });
}

export async function closeDatabase() {
  if (!dbPromise) return;
  const db = await dbPromise.catch(() => null);
  db?.close();
  dbPromise = null;
}

/** Destructive: used by tests and the "delete all data" setting. */
export async function deleteDatabase() {
  await closeDatabase();
  await new Promise((resolve, reject) => {
    const request = globalThis.indexedDB.deleteDatabase(dbName);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error ?? new Error('Could not delete the database.'));
    request.onblocked = () => resolve(); // another tab is still connected; deletion happens when it closes
  });
}

/** Approximate storage usage, when the browser exposes it. */
export async function estimateStorage() {
  if (globalThis.navigator?.storage?.estimate) {
    try {
      const { usage = 0, quota = 0 } = await globalThis.navigator.storage.estimate();
      return { usage, quota, supported: true };
    } catch {
      return { usage: 0, quota: 0, supported: false };
    }
  }
  return { usage: 0, quota: 0, supported: false };
}
