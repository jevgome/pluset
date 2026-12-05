// Registers the Pluset helper with Chrome (and Edge, Brave, Chromium) as a native messaging
// host, so the extension starts it whenever it needs it: nothing to start by hand or at login.
// Run once per computer, and again only if you move the project folder.
//
//   npm run helper:install [-- --id <extension id>]   register it
//   npm run helper:uninstall                            unregister it
//   npm run helper:status                               what's registered, and the helper's log
//
// Works on Windows, Windows with WSL (Chrome on Windows, the helper in WSL), macOS and Linux.
// The extension's ID is read from the browsers' profiles (where Pluset is loaded from this
// project's dist folder); pass --id to give it yourself (shown at chrome://extensions).

import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, release } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HOST = 'com.pluset.helper';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(root, 'dist');
const launcher = join(root, 'scripts', 'native-host.sh');
const logFile = join(homedir(), '.cache', 'pluset', 'helper.log');
const WIN = '/mnt/c/Windows/System32';

// PLUSET_HELPER_PLATFORM: for tests only (e.g. to try the Linux setup from WSL).
const platform =
  process.env.PLUSET_HELPER_PLATFORM || (process.platform === 'linux' && (process.env.WSL_DISTRO_NAME || /microsoft/i.test(release())) ? 'wsl' : process.platform);

/** Chromium browsers: their folder under each OS's app data, and their registry key on Windows. */
export const BROWSERS = [
  { name: 'Google Chrome', win: ['Google', 'Chrome'], mac: ['Google', 'Chrome'], linux: ['google-chrome'], reg: 'Software\\Google\\Chrome' },
  { name: 'Microsoft Edge', win: ['Microsoft', 'Edge'], mac: ['Microsoft Edge'], linux: ['microsoft-edge'], reg: 'Software\\Microsoft\\Edge' },
  { name: 'Brave', win: ['BraveSoftware', 'Brave-Browser'], mac: ['BraveSoftware', 'Brave-Browser'], linux: ['BraveSoftware', 'Brave-Browser'], reg: 'Software\\BraveSoftware\\Brave-Browser' },
  { name: 'Chromium', win: ['Chromium'], mac: ['Chromium'], linux: ['chromium'], reg: 'Software\\Chromium' },
];

function fail(msg) {
  console.error(msg);
  process.exit(1);
}

/* ---------- Windows, seen from Windows or from WSL ---------- */

const wslPath = (winPath) => execFileSync('wslpath', ['-u', winPath], { encoding: 'utf8' }).trim();
const winPath = (path) => execFileSync('wslpath', ['-w', path], { encoding: 'utf8' }).trim();

/** %LOCALAPPDATA%, as a path this script can use. */
function localAppData() {
  if (platform === 'win32') return process.env.LOCALAPPDATA ?? fail('LOCALAPPDATA isn’t set.');
  const v = execFileSync(`${WIN}/cmd.exe`, ['/c', 'echo %LOCALAPPDATA%'], { cwd: '/mnt/c', encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  return wslPath(v);
}

function reg(args) {
  const exe = platform === 'win32' ? 'reg.exe' : `${WIN}/reg.exe`;
  return spawnSync(exe, args, { cwd: platform === 'wsl' ? '/mnt/c' : undefined, encoding: 'utf8' });
}

/** Each browser's user data folder on this computer (where its profiles are). */
function userDataDir(b) {
  if (platform === 'win32' || platform === 'wsl') return join(localAppData(), ...b.win, 'User Data');
  if (platform === 'darwin') return join(homedir(), 'Library', 'Application Support', ...b.mac);
  return join(homedir(), '.config', ...b.linux);
}

/* ---------- Finding the extension's ID ---------- */

const norm = (p) => p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();

/**
 * IDs of the extensions loaded from `distPath` in a browser's profiles (their Preferences files
 * list each extension's folder). From WSL, Windows Chrome sees the folder as
 * \\wsl.localhost\<distro>\home\…, so it's matched by its end.
 */
export function findExtensionIds(dataDir, distPath, suffixMatch = false) {
  const want = norm(distPath);
  const ids = new Set();
  let profiles = [];
  try {
    profiles = readdirSync(dataDir).filter((d) => d === 'Default' || /^Profile \d+$/.test(d));
  } catch {
    return [];
  }
  for (const profile of profiles) {
    for (const file of ['Secure Preferences', 'Preferences']) {
      let prefs;
      try {
        prefs = JSON.parse(readFileSync(join(dataDir, profile, file), 'utf8'));
      } catch {
        continue;
      }
      for (const [id, ext] of Object.entries(prefs?.extensions?.settings ?? {})) {
        const path = typeof ext?.path === 'string' ? norm(ext.path) : '';
        if (path && (path === want || (suffixMatch && path.endsWith(want)))) ids.add(id);
      }
    }
  }
  return [...ids];
}

/** The host's manifest, which tells the browser what to start and which extensions may. */
export function hostManifest(path, ids) {
  return {
    name: HOST,
    description: 'Pluset helper (Claude Code and LibreOffice for the Pluset extension)',
    path,
    type: 'stdio',
    allowed_origins: ids.map((id) => `chrome-extension://${id}/`),
  };
}

/* ---------- The old way: started at Windows login (before native messaging) ---------- */

function removeOldStartup() {
  if (platform !== 'wsl') return;
  try {
    const appData = execFileSync(`${WIN}/cmd.exe`, ['/c', 'echo %APPDATA%'], { cwd: '/mnt/c', encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    const vbs = join(wslPath(appData), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', 'Pluset helper.vbs');
    if (!existsSync(vbs)) return;
    rmSync(vbs, { force: true });
    // Its keep-running loop, then the helper it started.
    spawnSync('pkill', ['-f', 'scripts/run-helper.sh']);
    spawnSync('pkill', ['-f', 'node helper/server.mjs']);
    console.log('Removed the old helper that started with Windows (Chrome starts it now).');
  } catch {
    /* nothing to remove */
  }
}

/* ---------- Commands ---------- */

function option(name) {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
}

function install() {
  if (!existsSync(join(dist, 'manifest.json'))) fail('Build Pluset first ("npm run build"), and load the dist folder at chrome://extensions.');
  const given = option('--id');
  if (given && !/^[a-p]{32}$/.test(given)) fail(`"${given}" isn’t an extension ID (32 letters a–p, shown at chrome://extensions).`);

  // Where Pluset is loaded, per browser.
  const targets = [];
  for (const b of BROWSERS) {
    const dir = userDataDir(b);
    if (!existsSync(dir)) continue;
    const ids = findExtensionIds(dir, dist, platform === 'wsl');
    if (given && !ids.includes(given)) ids.push(given);
    if (ids.length) targets.push({ browser: b, dir, ids });
  }
  if (!targets.length) {
    fail(
      `Couldn’t find Pluset in your browsers. Load the dist folder at chrome://extensions (Developer mode → Load unpacked):\n  ${platform === 'wsl' ? winPath(dist) : dist}\nthen run this again, or give the ID shown there: npm run helper:install -- --id <id>`,
    );
  }

  if (platform === 'win32' || platform === 'wsl') {
    // One manifest and launcher in %LOCALAPPDATA%\Pluset, registered for each browser.
    const folder = join(localAppData(), 'Pluset');
    mkdirSync(folder, { recursive: true });
    const bat = join(folder, 'pluset-helper.bat');
    const start =
      platform === 'wsl'
        ? `"%SystemRoot%\\System32\\wsl.exe" -d ${process.env.WSL_DISTRO_NAME} -e /bin/bash "${launcher}" %*`
        : `node "${join(root, 'helper', 'native.mjs')}" %*`;
    writeFileSync(bat, `@echo off\r\nrem Starts the Pluset helper for the browser. Remove with "npm run helper:uninstall".\r\n${start}\r\n`);
    if (platform === 'wsl') chmodSync(launcher, 0o755);
    const json = join(folder, `${HOST}.json`);
    const ids = [...new Set(targets.flatMap((t) => t.ids))];
    writeFileSync(json, `${JSON.stringify(hostManifest(platform === 'wsl' ? winPath(bat) : bat, ids), null, 2)}\n`);
    const jsonForWindows = platform === 'wsl' ? winPath(json) : json;
    for (const t of targets) {
      const r = reg(['add', `HKCU\\${t.browser.reg}\\NativeMessagingHosts\\${HOST}`, '/ve', '/t', 'REG_SZ', '/d', jsonForWindows, '/f']);
      if (r.status !== 0) fail(`Couldn’t register with ${t.browser.name}: ${r.stderr || r.stdout}`);
    }
  } else {
    chmodSync(launcher, 0o755);
    for (const t of targets) {
      const folder = join(t.dir, 'NativeMessagingHosts');
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, `${HOST}.json`), `${JSON.stringify(hostManifest(launcher, t.ids), null, 2)}\n`);
    }
  }
  removeOldStartup();
  for (const t of targets) console.log(`Registered with ${t.browser.name} for Pluset (${t.ids.join(', ')}).`);
  console.log('\nNow reload Pluset at chrome://extensions. The browser starts the helper whenever Pluset needs it; nothing else to run.');
  console.log(`(Run this again only if you move the project folder. Helper log: ${logFile})`);
}

function uninstall() {
  if (platform === 'win32' || platform === 'wsl') {
    for (const b of BROWSERS) reg(['delete', `HKCU\\${b.reg}\\NativeMessagingHosts\\${HOST}`, '/f']);
    rmSync(join(localAppData(), 'Pluset'), { recursive: true, force: true });
  } else {
    for (const b of BROWSERS) rmSync(join(userDataDir(b), 'NativeMessagingHosts', `${HOST}.json`), { force: true });
  }
  removeOldStartup();
  console.log('Unregistered the Pluset helper. To use it without this, run "npm run helper" in a terminal and paste its token into AI settings.');
}

function status() {
  let any = false;
  for (const b of BROWSERS) {
    let file = null;
    if (platform === 'win32' || platform === 'wsl') {
      const r = reg(['query', `HKCU\\${b.reg}\\NativeMessagingHosts\\${HOST}`, '/ve']);
      const m = r.status === 0 ? /REG_SZ\s+(.+)/.exec(r.stdout) : null;
      if (m) file = platform === 'wsl' ? wslPath(m[1].trim()) : m[1].trim();
    } else {
      const f = join(userDataDir(b), 'NativeMessagingHosts', `${HOST}.json`);
      if (existsSync(f)) file = f;
    }
    if (!file) continue;
    any = true;
    let ids = '(its file is missing: run "npm run helper:install" again)';
    try {
      ids = JSON.parse(readFileSync(file, 'utf8')).allowed_origins.map((o) => o.replace(/^chrome-extension:\/\/|\/$/g, '')).join(', ');
    } catch {
      /* keep the note */
    }
    console.log(`${b.name}: registered for Pluset ${ids}`);
  }
  if (!any) console.log('Not registered. Run "npm run helper:install".');
  if (existsSync(logFile)) {
    const lines = readFileSync(logFile, 'utf8').trimEnd().split('\n').slice(-8);
    console.log(`\nLast lines of ${logFile}:\n${lines.join('\n')}`);
  }
}

const command = process.argv[2];
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (command === 'install') install();
  else if (command === 'uninstall') uninstall();
  else if (command === 'status') status();
  else fail('Usage: node scripts/helper-service.mjs install [--id <extension id>] | uninstall | status');
}
