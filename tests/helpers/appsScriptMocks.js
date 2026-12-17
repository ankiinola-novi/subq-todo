/**
 * A faithful-enough in-memory mock of the Apps Script services used by the
 * backend, loaded into a Node `vm` context together with the real .gs files.
 */
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';

export const TEST_SECRET = 'test-secret-test-secret-test-secret';
const BACKEND_DIR = join(process.cwd(), 'google-apps-script');
const FILES = ['Config.gs', 'Validation.gs', 'Auth.gs', 'EmailService.gs', 'ReminderService.gs', 'Code.gs'];

class FakeRange {
  constructor(sheet, row, col, numRows, numCols) {
    this.sheet = sheet;
    this.row = row;
    this.col = col;
    this.numRows = numRows;
    this.numCols = numCols;
  }

  getValues() {
    const values = [];
    for (let r = 0; r < this.numRows; r += 1) {
      const source = this.sheet.rows[this.row - 1 + r] ?? [];
      const line = [];
      for (let c = 0; c < this.numCols; c += 1) line.push(source[this.col - 1 + c] ?? '');
      values.push(line);
    }
    return values;
  }

  setValues(values) {
    for (let r = 0; r < values.length; r += 1) {
      const rowIndex = this.row - 1 + r;
      while (this.sheet.rows.length <= rowIndex) this.sheet.rows.push([]);
      const target = this.sheet.rows[rowIndex];
      for (let c = 0; c < (values[r]?.length ?? 0); c += 1) target[this.col - 1 + c] = values[r][c];
    }
  }
}

class FakeSheet {
  constructor(name) {
    this.name = name;
    this.rows = [];
    this.frozenRows = 0;
  }

  getName() {
    return this.name;
  }

  getLastRow() {
    let last = 0;
    this.rows.forEach((row, index) => {
      if (row && row.some((cell) => cell !== '' && cell !== null && cell !== undefined)) last = index + 1;
    });
    return last;
  }

  getRange(row, col, numRows = 1, numCols = 1) {
    return new FakeRange(this, row, col, numRows, numCols);
  }

  appendRow(values) {
    this.rows.push([...values]);
  }

  setFrozenRows(count) {
    this.frozenRows = count;
  }

  deleteRows(start, howMany) {
    this.rows.splice(start - 1, howMany);
  }
}

class FakeSpreadsheet {
  constructor() {
    this.sheets = new Map();
  }

  getSheetByName(name) {
    return this.sheets.get(name) ?? null;
  }

  insertSheet(name) {
    const sheet = new FakeSheet(name);
    this.sheets.set(name, sheet);
    return sheet;
  }
}

export function createBackendSandbox() {
  const spreadsheet = new FakeSpreadsheet();
  const mail = {
    sent: [],
    attempts: 0,
    failWith: null,
    sendEmail(options) {
      this.attempts += 1;
      if (this.failWith) {
        const error = this.failWith instanceof Error ? this.failWith : new Error(String(this.failWith));
        throw error;
      }
      this.sent.push({ ...options });
    },
  };

  const lock = {
    forceBusy: false,
    locked: false,
    getScriptLock() {
      const state = this;
      return {
        tryLock() {
          if (state.forceBusy || state.locked) return false;
          state.locked = true;
          return true;
        },
        waitLock() {
          if (state.forceBusy) throw new Error('Lock timeout');
        },
        releaseLock() {
          state.locked = false;
        },
        hasLock() {
          return state.locked;
        },
      };
    },
  };

  const properties = {};
  const cacheStore = new Map();
  const scriptTriggers = [];

  const sandbox = {
    console,
    SpreadsheetApp: {
      getActiveSpreadsheet: () => spreadsheet,
      openById: () => spreadsheet,
      flush: () => {},
    },
    MailApp: mail,
    LockService: lock,
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (key) => (Object.prototype.hasOwnProperty.call(properties, key) ? properties[key] : null),
        setProperty: (key, value) => {
          properties[key] = String(value);
        },
        deleteProperty: (key) => {
          delete properties[key];
        },
        getProperties: () => ({ ...properties }),
      }),
    },
    Utilities: {
      computeHmacSha256Signature(value, key) {
        const digest = createHmac('sha256', String(key)).update(String(value), 'utf8').digest();
        // Apps Script returns signed bytes.
        return Array.from(digest, (byte) => (byte > 127 ? byte - 256 : byte));
      },
      formatDate(date) {
        return new Date(date).toISOString();
      },
    },
    CacheService: {
      getScriptCache: () => ({
        get(key) {
          const entry = cacheStore.get(key);
          if (!entry) return null;
          if (entry.expiresAt < Date.now()) {
            cacheStore.delete(key);
            return null;
          }
          return entry.value;
        },
        put(key, value, seconds) {
          cacheStore.set(key, { value: String(value), expiresAt: Date.now() + (seconds ?? 0) * 1000 });
        },
        remove(key) {
          cacheStore.delete(key);
        },
      }),
    },
    Session: {
      getEffectiveUser: () => ({ getEmail: () => 'owner@example.com' }),
      getScriptTimeZone: () => 'Etc/UTC',
    },
    ScriptApp: {
      getProjectTriggers: () => scriptTriggers.slice(),
      deleteTrigger: (trigger) => {
        const index = scriptTriggers.indexOf(trigger);
        if (index >= 0) scriptTriggers.splice(index, 1);
      },
      newTrigger: (handler) => ({
        timeBased: () => ({
          everyMinutes: (minutes) => ({
            create: () => {
              const trigger = { handler, minutes, getHandlerFunction: () => handler };
              scriptTriggers.push(trigger);
              return trigger;
            },
          }),
        }),
      }),
    },
    ContentService: {
      MimeType: { JSON: 'application/json' },
      createTextOutput(text) {
        return {
          text,
          mimeType: 'text/plain',
          setMimeType(mimeType) {
            this.mimeType = mimeType;
            return this;
          },
          getContent() {
            return this.text;
          },
        };
      },
    },
    Logger: { log: () => {} },
  };

  const context = vm.createContext(sandbox);
  for (const file of FILES) {
    vm.runInContext(readFileSync(join(BACKEND_DIR, file), 'utf8'), context, { filename: file });
  }

  properties.SHARED_SECRET = TEST_SECRET;
  properties.REMINDER_EMAIL = 'owner@example.com';

  return {
    sandbox,
    context,
    mocks: { spreadsheet, mail, lock, properties, cacheStore, scriptTriggers },
  };
}

/** Build a correctly signed request envelope. */
export function signEnvelope(payload, { secret = TEST_SECRET, ts = Math.floor(Date.now() / 1000), nonce = Math.random().toString(36).slice(2) + Date.now().toString(36) } = {}) {
  const payloadString = typeof payload === 'string' ? payload : JSON.stringify(payload);
  const signature = createHmac('sha256', secret).update(`${ts}.${nonce}.${payloadString}`).digest('hex');
  return { v: 1, ts, nonce, payload: payloadString, sig: signature };
}

/** Invoke the backend's doPost with a signed payload and parse the response. */
export function callBackend(sandbox, payload, options = {}) {
  const envelope = signEnvelope(payload, options);
  const output = sandbox.doPost({ postData: { contents: JSON.stringify(envelope) } });
  return JSON.parse(output.getContent());
}

/** Invoke doPost with an arbitrary raw body string. */
export function callBackendRaw(sandbox, rawBody) {
  const output = sandbox.doPost({ postData: { contents: rawBody } });
  return JSON.parse(output.getContent());
}

export function reminderRows(sandbox) {
  const sheet = sandbox.SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Reminders');
  if (!sheet || sheet.getLastRow() < 2) return [];
  return sheet.getRange(2, 1, sheet.getLastRow() - 1, 9).getValues();
}
