import { configureDatabase, deleteDatabase, openDatabase } from '../../src/database/db.js';

let counter = 0;

/** Point the app at a fresh, isolated IndexedDB database for one test. */
export async function freshDatabase() {
  counter += 1;
  const name = `subq-test-${process.pid}-${Date.now()}-${counter}`;
  configureDatabase({ name });
  await openDatabase();
  return name;
}

/** Close and delete the current test database. */
export async function dropDatabase() {
  await deleteDatabase();
}

export function isoAt(offsetMinutes = 0, base = Date.now()) {
  return new Date(base + offsetMinutes * 60000).toISOString();
}

export function localIso(year, month, day, hour = 12, minute = 0) {
  return new Date(year, month - 1, day, hour, minute, 0, 0).toISOString();
}
