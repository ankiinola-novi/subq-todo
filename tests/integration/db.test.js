import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { freshDatabase, dropDatabase } from '../helpers/db.js';
import { count, del, get, getAll, put, clearStore } from '../../src/database/db.js';
import {
  addCategory,
  getSetting,
  getSettings,
  patchSetting,
  removeCategory,
  setSetting,
} from '../../src/database/settings.js';

beforeEach(async () => {
  await freshDatabase();
});

afterEach(async () => {
  await dropDatabase();
});

describe('IndexedDB wrapper', () => {
  it('stores, reads, counts and deletes records', async () => {
    await put('settings', { key: 'probe', value: { n: 1 } });
    expect(await get('settings', 'probe')).toEqual({ key: 'probe', value: { n: 1 } });
    expect(await count('settings')).toBe(1);
    await del('settings', 'probe');
    expect(await get('settings', 'probe')).toBeUndefined();
    expect(await getAll('settings')).toEqual([]);
  });

  it('clears a store', async () => {
    await put('settings', { key: 'a', value: 1 });
    await put('settings', { key: 'b', value: 2 });
    await clearStore('settings');
    expect(await getAll('settings')).toEqual([]);
  });
});

describe('settings', () => {
  it('returns defaults when nothing was stored', async () => {
    const settings = await getSettings();
    expect(settings.theme).toBe('system');
    expect(settings.cloud.lastStatus).toBe('not_configured');
    expect(settings.backup.autoEnabled).toBe(true);
    expect(Array.isArray(settings.categories)).toBe(true);
  });

  it('persists top-level and nested values', async () => {
    await setSetting('theme', 'dark');
    expect(await getSetting('theme')).toBe('dark');
    await patchSetting('cloud', { endpoint: 'https://example.com/exec', lastStatus: 'unverified' });
    const settings = await getSettings();
    expect(settings.cloud.endpoint).toBe('https://example.com/exec');
    expect(settings.cloud.lastStatus).toBe('unverified');
    // Untouched nested defaults survive the patch.
    expect(settings.cloud.lastError).toBeNull();
  });

  it('manages the category list', async () => {
    await setSetting('categories', ['Work']);
    await addCategory('Home');
    await addCategory('Home');
    expect(await getSetting('categories')).toEqual(['Work', 'Home']);
    await removeCategory('Work');
    expect(await getSetting('categories')).toEqual(['Home']);
  });
});
