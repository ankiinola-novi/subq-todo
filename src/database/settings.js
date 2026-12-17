/**
 * Settings repository with safe defaults.
 *
 * The reminder shared secret is stored here (IndexedDB, local only).
 * It is never included in backups or logs.
 */
import { get, put, getAll } from './db.js';

export const DEFAULT_SETTINGS = {
  theme: 'system',
  categories: ['Work', 'Personal', 'Errands', 'Health', 'Learning'],
  cloud: {
    endpoint: '',
    secret: '',
    lastCheckAt: null,
    lastStatus: 'not_configured',
    lastError: null,
    lastSyncAt: null,
  },
  backup: {
    autoEnabled: true,
    frequencyHours: 24,
    retention: 10,
    lastBackupAt: null,
    directoryEnabled: false,
    directoryStatus: 'not_selected',
    lastDirectoryError: null,
  },
  ui: {
    sort: 'deadline',
  },
};

const OBJECT_KEYS = new Set(['cloud', 'backup', 'ui']);

function mergeSettings(stored) {
  const merged = {};
  for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) {
    if (OBJECT_KEYS.has(key)) merged[key] = { ...value, ...(stored[key] ?? {}) };
    else merged[key] = stored[key] ?? value;
  }
  return merged;
}

export async function getSetting(key, fallback = null) {
  const record = await get('settings', key);
  if (!record) return fallback ?? DEFAULT_SETTINGS[key] ?? null;
  if (OBJECT_KEYS.has(key)) return { ...DEFAULT_SETTINGS[key], ...record.value };
  return record.value;
}

export async function setSetting(key, value) {
  await put('settings', { key, value });
  return value;
}

export async function patchSetting(key, partial) {
  const current = await getSetting(key, {});
  const next = { ...current, ...partial };
  await setSetting(key, next);
  return next;
}

export async function getSettings() {
  const records = await getAll('settings');
  const stored = Object.fromEntries(records.map((record) => [record.key, record.value]));
  return mergeSettings(stored);
}

export async function addCategory(name) {
  const clean = String(name ?? '').trim();
  if (!clean) return null;
  const categories = await getSetting('categories', []);
  if (categories.includes(clean)) return categories;
  const next = [...categories, clean].slice(0, 100);
  await setSetting('categories', next);
  return next;
}

export async function removeCategory(name) {
  const categories = await getSetting('categories', []);
  const next = categories.filter((category) => category !== name);
  await setSetting('categories', next);
  return next;
}

export function cloudStatusLabel(status) {
  switch (status) {
    case 'unverified':
      return 'Configured, not verified';
    case 'connected':
      return 'Connected';
    case 'authorization_required':
      return 'Authorization required';
    case 'sync_failed':
      return 'Synchronization failed';
    case 'unavailable':
      return 'Reminder service unavailable';
    case 'not_configured':
    default:
      return 'Not configured';
  }
}
