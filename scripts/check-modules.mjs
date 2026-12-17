/**
 * Static syntax check for every browser module plus the service worker.
 * Runs `node --check` on each file; no execution, no network.
 */
import { readdir } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { spawnSync } from 'node:child_process';

const ROOT = process.cwd();
const TARGETS = ['src', 'scripts'];
const files = [];

async function walk(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) await walk(full);
    else if (/\.(js|mjs)$/.test(entry.name)) files.push(full);
  }
}

for (const target of TARGETS) await walk(join(ROOT, target));
files.push(join(ROOT, 'sw.js'));

let failed = 0;
for (const file of files.sort()) {
  const result = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
  if (result.status !== 0) {
    failed += 1;
    console.error(`✗ ${relative(ROOT, file)}\n${result.stderr}`);
  }
}
if (failed) {
  console.error(`\n${failed} file(s) failed the syntax check.`);
  process.exit(1);
}
console.log(`✓ ${files.length} files passed the syntax check.`);
