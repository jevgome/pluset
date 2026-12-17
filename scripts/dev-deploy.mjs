// Rebuilds Pluset and puts the new build in place whenever its code changed since the last time:
// the extension in dist/ and the Obsidian plugin in your vault. Run by a Claude Code hook at the end
// of each turn (.claude/settings.local.json), or by hand: node scripts/dev-deploy.mjs
//
// Each build made here carries an ID (__PLUSET_DEV_BUILD__), also written to dev-reload.json next
// to it. The extension and the plugin check that file and reload themselves when it no longer
// matches the build they run (src/devReload.ts, obsidian/main.ts). A plain "npm run build" has no ID
// and doesn't reload itself.
//
// As a hook: says nothing when nothing changed; a failed build is reported to Claude once (not
// again right after, so it can't hold the turn open), and retried at the next turn.

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const STATE = join(root, 'node_modules', '.cache', 'pluset-dev', 'state.json');
/** What goes into a build. */
const WATCHED = ['src', 'obsidian', 'public', 'app.html', 'offscreen.html', 'vite.config.ts', 'vite.content.config.ts', 'vite.obsidian.config.ts', 'package.json', 'package-lock.json', 'tsconfig.json'];

const hookInput = (() => {
  if (process.stdin.isTTY) return {};
  try {
    return JSON.parse(readFileSync(0, 'utf8') || '{}');
  } catch {
    return {};
  }
})();

/** A fingerprint of the watched files: their paths, sizes and times. */
function fingerprint() {
  const hash = createHash('sha256');
  const walk = (rel) => {
    const full = join(root, rel);
    if (!existsSync(full)) return;
    const st = statSync(full);
    if (st.isDirectory()) {
      for (const name of readdirSync(full).sort()) walk(join(rel, name));
    } else hash.update(`${rel}\0${st.size}\0${st.mtimeMs}\n`);
  };
  for (const w of WATCHED) walk(w);
  return hash.digest('hex');
}

const readState = () => {
  try {
    return JSON.parse(readFileSync(STATE, 'utf8'));
  } catch {
    return {};
  }
};
const writeState = (s) => {
  mkdirSync(dirname(STATE), { recursive: true });
  writeFileSync(STATE, JSON.stringify(s));
};
const say = (message) => console.log(JSON.stringify({ systemMessage: message, suppressOutput: true }));
const tail = (text) => text.trim().split('\n').slice(-25).join('\n');

const now = fingerprint();
const state = readState();
if (state.built === now) process.exit(0);

const id = `${Date.now()}`;
const build = spawnSync('npm', ['run', 'build'], { cwd: root, env: { ...process.env, PLUSET_DEV_BUILD: id }, encoding: 'utf8' });
if (build.status !== 0) {
  const out = tail(`${build.stdout}\n${build.stderr}`);
  if (hookInput.stop_hook_active) {
    say('Pluset’s build failed again; the extension and plugin keep the last good build.');
    process.exit(0);
  }
  console.log(JSON.stringify({ decision: 'block', reason: `Pluset's automatic rebuild failed, so the extension and Obsidian plugin still run the last good build. Fix it:\n${out}` }));
  process.exit(0);
}

// The extension reloads itself once dist/dev-reload.json differs from the build it runs.
writeFileSync(join(root, 'dist', 'dev-reload.json'), JSON.stringify({ id }));
writeFileSync(join(root, 'dist-obsidian', 'dev-reload.json'), JSON.stringify({ id }));
const install = spawnSync('node', [join(root, 'scripts', 'install-plugin.mjs')], { cwd: root, encoding: 'utf8' });
writeState({ built: now, id });
say(
  install.status === 0
    ? 'Rebuilt Pluset: the extension and the Obsidian plugin reload themselves.'
    : `Rebuilt the Pluset extension (it reloads itself). The Obsidian plugin wasn’t installed: ${tail(install.stderr || install.stdout)}`,
);
