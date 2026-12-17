// Shared test setup. fake-indexeddb provides IndexedDB in Node so the real
// database layer can be exercised in integration tests.
import 'fake-indexeddb/auto';

// Node 26 exposes an experimental global localStorage that is unavailable
// without a flag; in happy-dom tests it shadows the DOM implementation.
// Provide a small in-memory Storage when the environment lacks one.
if (typeof window !== 'undefined' && !window.localStorage) {
  const map = new Map();
  const storage = {
    get length() {
      return map.size;
    },
    key: (index) => [...map.keys()][index] ?? null,
    getItem: (key) => (map.has(String(key)) ? map.get(String(key)) : null),
    setItem: (key, value) => map.set(String(key), String(value)),
    removeItem: (key) => map.delete(String(key)),
    clear: () => map.clear(),
  };
  Object.defineProperty(window, 'localStorage', { value: storage, configurable: true });
}
