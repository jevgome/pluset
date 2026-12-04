// Runs the Pluset helper in the background, started at Windows login, so it doesn't need
// a terminal kept open. WSL only (where Chrome runs on Windows and the helper in Linux).
//
//   npm run helper:install     start it at login (and now)
//   npm run helper:uninstall   stop it and don't start it at login any more
//   npm run helper:status      is it running? (and the token for Pluset's AI settings)
//   npm run helper:stop        stop it until the next login
//
// It's started by a small script in the Windows Startup folder that runs
// scripts/run-helper.sh in WSL with no window; that keeps it running, restarts it when its
// code changes or it stops, and logs to ~/.cache/pluset/helper.log.

import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const runner = join(root, 'scripts', 'run-helper.sh');
const logFile = join(homedir(), '.cache', 'pluset', 'helper.log');
const tokenFile = join(homedir(), '.config', 'pluset', 'helper-token');
const port = Number(process.env.PLUSET_HELPER_PORT || 48230);
const WIN = '/mnt/c/Windows/System32';

function fail(msg) {
  console.error(msg);
  process.exit(1);
}

/** The Windows Startup folder, as a WSL path. */
function startupFolder() {
  if (!process.env.WSL_DISTRO_NAME || !existsSync(`${WIN}/cmd.exe`)) fail('This sets the helper up to start with Windows, so it only works in WSL.');
  const appData = execFileSync(`${WIN}/cmd.exe`, ['/c', 'echo %APPDATA%'], { cwd: '/mnt/c', encoding: 'utf8' }).trim();
  return join(execFileSync('wslpath', ['-u', appData], { encoding: 'utf8' }).trim(), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup');
}

const starter = () => join(startupFolder(), 'Pluset helper.vbs');

async function running() {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(2000) });
    return res.status === 200 || res.status === 401;
  } catch {
    return false;
  }
}

function stop() {
  // The keep-running loop first, then the helper itself.
  spawnSync('pkill', ['-f', runner]);
  spawnSync('pkill', ['-f', 'helper/server.mjs']);
}

const token = () => (existsSync(tokenFile) ? readFileSync(tokenFile, 'utf8').trim() : null);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function install() {
  chmodSync(runner, 0o755);
  const vbs = starter();
  // wsl.exe runs the keep-running script; window style 0 = hidden. Keeping wsl.exe running also keeps WSL up.
  const cmd = `wsl.exe -d ${process.env.WSL_DISTRO_NAME} --exec ${runner}`;
  writeFileSync(vbs, `' Starts the Pluset helper in WSL at login, with no window. Remove with "npm run helper:uninstall".\r\nCreateObject("WScript.Shell").Run "${cmd}", 0, False\r\n`);
  console.log(`Added to Windows startup: ${vbs}`);
  if (await running()) {
    console.log('\nA helper is already running (probably in a terminal). Stop it with Ctrl+C there; the background one takes over within a few seconds.');
  }
  // Start it now, the same way login will.
  spawnSync(`${WIN}/wscript.exe`, [execFileSync('wslpath', ['-w', vbs], { encoding: 'utf8' }).trim()], { cwd: '/mnt/c', stdio: 'ignore' });
  for (let i = 0; i < 20 && !(await running()); i++) await sleep(500);
  await status();
}

async function status() {
  const up = await running();
  console.log(up ? `\nThe helper is running (http://localhost:${port}).` : '\nThe helper isn’t running.');
  if (up && token()) console.log(`Token for Pluset → AI settings → Helper token:\n\n  ${token()}\n`);
  console.log(`Log: ${logFile}`);
}

const command = process.argv[2];
if (command === 'install') await install();
else if (command === 'uninstall') {
  const vbs = starter();
  rmSync(vbs, { force: true });
  stop();
  console.log(`Removed ${vbs} and stopped the helper. Run "npm run helper" to use it in a terminal again.`);
} else if (command === 'stop') {
  stop();
  console.log('Stopped the helper. It starts again at your next login (or with "npm run helper:install").');
} else if (command === 'status') await status();
else fail('Usage: node scripts/helper-service.mjs install | uninstall | status | stop');
