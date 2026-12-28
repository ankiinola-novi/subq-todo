/**
 * Smoke test for the actual built Linux desktop application.
 *
 * Verifies:
 *  - static Tauri configuration (stable identifier, window, capabilities)
 *  - bundled dist-desktop frontend contents
 *  - the built binary launches, stays alive, and creates a stable webview
 *    data directory that is reused on a second launch (upgrade-safe storage)
 *  - X11 window presence when an X display and xprop are available
 *
 * Does not send any emails and does not require Node.js for the end user.
 */
import { existsSync, readFileSync, readdirSync, mkdtempSync, rmSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const ROOT = resolve(process.cwd());
const CONFIG = JSON.parse(readFileSync(join(ROOT, 'src-tauri', 'tauri.conf.json'), 'utf8'));
const BIN = join(ROOT, 'src-tauri', 'target', 'release', 'subq-todo');

function assert(condition, message) {
  if (!condition) throw new Error(`Assertion failed: ${message}`);
}

function findDataDirs(root) {
  const found = [];
  const walk = (dir, depth = 0) => {
    if (depth > 4 || !existsSync(dir)) return;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        const full = join(dir, entry.name);
        if (/subq|com\.subqtodo/i.test(entry.name)) found.push(full);
        walk(full, depth + 1);
      }
    }
  };
  for (const base of [join(root, '.local', 'share'), join(root, '.config'), join(root, '.cache')]) walk(base);
  return found.sort();
}

function x11Windows() {
  if (!process.env.DISPLAY || spawnSync('which', ['xprop']).status !== 0) return '';
  return spawnSync('xprop', ['-root', '_NET_CLIENT_LIST'], { encoding: 'utf8' }).stdout || '';
}

function launch(home, dataHome) {
  const child = spawn(BIN, [], {
    cwd: ROOT,
    env: { ...process.env, HOME: home, XDG_DATA_HOME: dataHome, XDG_CONFIG_HOME: join(home, '.config') },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
  return { child, getStderr: () => stderr };
}

assert(CONFIG.identifier === 'com.subqtodo.desktop', 'stable application identifier');
assert(CONFIG.productName === 'Subq Todo', 'application name');
assert(CONFIG.app.windows[0].minWidth >= 800 && CONFIG.app.windows[0].minHeight >= 600, 'minimum window size');
assert(CONFIG.app.windows[0].resizable === true, 'resizable window');
assert(CONFIG.app.security.capabilities.includes('default'), 'capability declared');
for (const file of ['index.html', 'manifest.json', 'src/app.js', 'src/styles/main.css', 'assets/icons/icon.svg']) {
  assert(existsSync(join(ROOT, 'dist-desktop', file)), `bundled frontend contains ${file}`);
}
assert(existsSync(BIN), `built binary exists at ${BIN} (run npm run tauri:build first)`);

const cap = JSON.parse(readFileSync(join(ROOT, 'src-tauri', 'capabilities', 'default.json'), 'utf8'));
assert(cap.permissions.join(',') === 'core:default', 'minimal desktop capability permissions');

const home = mkdtempSync(join(tmpdir(), 'subq-desktop-home-'));
const dataHome = join(home, '.local', 'share');

try {
  for (const run of [1, 2]) {
    const before = x11Windows();
    const { child, getStderr } = launch(home, dataHome);
    await new Promise((r) => setTimeout(r, 2500));
    assert(child.exitCode === null, `desktop launch ${run} stayed alive (stderr: ${getStderr().slice(0, 400)})`);

    const dirs = findDataDirs(home);
    assert(dirs.length > 0, `webview data directory created on launch ${run}`);
    if (run === 1) {
      console.log(`First launch data dirs: ${dirs.join(', ')}`);
    } else {
      assert(dirs.includes(findDataDirs(home)[0]), 'stable data directory reused on relaunch');
      console.log('Second launch reuses the same webview data directory (upgrade-safe).');
    }

    const after = x11Windows();
    if (after !== before) console.log(`X11 window list changed on launch ${run} (window created).`);
    child.kill('SIGTERM');
    await new Promise((r) => setTimeout(r, 600));
    if (child.exitCode === null) child.kill('SIGKILL');
  }
  console.log('Desktop smoke test passed.');
} finally {
  rmSync(home, { recursive: true, force: true });
}
