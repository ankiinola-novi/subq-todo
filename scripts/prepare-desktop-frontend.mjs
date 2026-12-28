/**
 * Copy only the static browser frontend into dist-desktop/ for Tauri bundling.
 * Keeps Node modules, tests, screenshots and git metadata out of the installer.
 * No build step or bundler is required: the vanilla JS modules are served as-is.
 */
import { cp, mkdir, rm } from 'node:fs/promises';
import { resolve } from 'node:path';

const ROOT = resolve(process.cwd());
const OUT = resolve(ROOT, 'dist-desktop');

await rm(OUT, { recursive: true, force: true });
await mkdir(OUT, { recursive: true });

for (const entry of ['index.html', 'manifest.json', 'sw.js', 'src', 'assets']) {
  await cp(resolve(ROOT, entry), resolve(OUT, entry), { recursive: true });
}

console.log('Prepared dist-desktop/ from the existing browser frontend.');
