// Copies the built Obsidian plugin (dist-obsidian/) into a vault's .obsidian/plugins/pluset/.
//
//   npm run plugin:install                 the vault Pluset's helper uses (set in the extension)
//   npm run plugin:install -- <vault path> another vault (e.g. on a computer without the helper)
//
// Build it first ("npm run build", or "npm run build:obsidian" for just the plugin). Then in
// Obsidian: Settings → Community plugins → turn on Pluset (after a reinstall: turn it off and on,
// or reload Obsidian).

import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
// Same path rules as the helper: a Windows path works from WSL.
import { localPath } from '../helper/vault.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const FILES = ['main.js', 'styles.css', 'manifest.json'];
/** Python for practice problems (about 13 MB). */
const PYODIDE = ['pyodide.asm.mjs', 'pyodide.asm.wasm', 'python_stdlib.zip', 'pyodide-lock.json'].map((f) => `pyodide/${f}`);

function vaultPath() {
  const given = process.argv[2];
  if (given) return localPath(given);
  try {
    return JSON.parse(readFileSync(join(homedir(), '.config', 'pluset', 'vault.json'), 'utf8')).local;
  } catch {
    console.error('Which vault? Pass its path: npm run plugin:install -- "/path/to/vault" (or set it in the Pluset extension first).');
    process.exit(1);
  }
}

const vault = vaultPath();
if (!existsSync(join(vault, '.obsidian'))) {
  console.error(`${vault} isn’t an Obsidian vault (it has no .obsidian folder).`);
  process.exit(1);
}
for (const f of [...FILES, ...PYODIDE]) {
  if (!existsSync(join(root, 'dist-obsidian', f))) {
    console.error(`dist-obsidian/${f} is missing: run "npm run build" first.`);
    process.exit(1);
  }
}
const target = join(vault, '.obsidian', 'plugins', 'pluset');
mkdirSync(join(target, 'pyodide'), { recursive: true });
for (const f of FILES) copyFileSync(join(root, 'dist-obsidian', f), join(target, f));
// Pyodide only changes with a Pyodide update: skip files already there at the same size.
for (const f of PYODIDE) {
  const to = join(target, f);
  if (!existsSync(to) || statSync(to).size !== statSync(join(root, 'dist-obsidian', f)).size) copyFileSync(join(root, 'dist-obsidian', f), to);
}
// A build from scripts/dev-deploy.mjs: its ID last, so the plugin reloads only once the rest is in place.
const stamp = join(root, 'dist-obsidian', 'dev-reload.json');
if (existsSync(stamp)) copyFileSync(stamp, join(target, 'dev-reload.json'));
const kb = Math.round([...FILES, ...PYODIDE].reduce((n, f) => n + statSync(join(target, f)).size, 0) / 1024);
console.log(`Installed the Pluset plugin (${kb} KB) in ${target}`);
console.log('In Obsidian: Settings → Community plugins → turn on Pluset (if it was on already, turn it off and on).');
