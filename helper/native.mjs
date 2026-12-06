// The Pluset helper as a Chrome native messaging host: Chrome starts it when the extension
// connects (registered once with "npm run helper:install") and stops it when the connection
// closes, so nothing has to be started by hand or at login, on Windows, WSL, macOS or Linux.
//
// It runs the same HTTP helper as "npm run helper" (helper/server.mjs) and tells the extension
// where it is and its token, over Chrome's native messaging pipe: messages on stdin/stdout,
// each a 4-byte length (this computer's byte order) and JSON. Nothing else may be written to
// stdout, so the helper's log goes to ~/.cache/pluset/helper.log.

import { appendFileSync, mkdirSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHelper, loadOrCreateToken, VERSION } from './server.mjs';
import { findSoffice } from './convert.mjs';

const state = join(homedir(), '.cache', 'pluset');
mkdirSync(state, { recursive: true });
const logFile = join(state, 'helper.log');

function log(message) {
  try {
    // Keep the log small: start it over once it passes 1 MB.
    if (statSync(logFile, { throwIfNoEntry: false })?.size > 1_048_576) writeFileSync(logFile, '', { mode: 0o600 });
    appendFileSync(logFile, `[${new Date().toLocaleString()}] ${message}\n`, { mode: 0o600 });
  } catch {
    /* no log, no problem */
  }
}

/** One message to the extension. */
export function frame(message) {
  const body = Buffer.from(JSON.stringify(message), 'utf8');
  const head = Buffer.alloc(4);
  head.writeUInt32LE(body.length, 0);
  return Buffer.concat([head, body]);
}

/** Splits stdin into messages; calls `onMessage` with each. */
export function reader(onMessage) {
  let buffered = Buffer.alloc(0);
  return (chunk) => {
    buffered = Buffer.concat([buffered, chunk]);
    while (buffered.length >= 4) {
      const size = buffered.readUInt32LE(0);
      if (buffered.length < 4 + size) break;
      const body = buffered.subarray(4, 4 + size).toString('utf8');
      buffered = buffered.subarray(4 + size);
      try {
        onMessage(JSON.parse(body));
      } catch {
        /* not JSON: ignore */
      }
    }
  };
}

const send = (message) => process.stdout.write(frame(message));

/** Is a helper with this token already answering at `url` (one started with "npm run helper")? */
async function helperAt(url, token) {
  try {
    const res = await fetch(`${url}/health`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(2000) });
    return res.ok;
  } catch {
    return false;
  }
}

/** Starts the HTTP helper on `port`, or on any free port if that one is taken; resolves with its port. */
function listen(server, port) {
  return new Promise((resolve, reject) => {
    const onError = (e) => {
      server.off('error', onError);
      if (e.code === 'EADDRINUSE' && port !== 0) resolve(listen(server, 0));
      else reject(e);
    };
    server.on('error', onError);
    server.listen(port, '127.0.0.1', () => {
      server.off('error', onError);
      resolve(server.address().port);
    });
  });
}

async function main() {
  // Chrome closing the connection (the extension reloaded, or Chrome quit) ends the helper.
  process.stdin.on('data', reader((m) => m?.type === 'ping' && send({ type: 'pong' })));
  process.stdin.on('end', () => {
    log('Chrome closed the connection; stopping.');
    process.exit(0);
  });

  const token = loadOrCreateToken(join(homedir(), '.config', 'pluset', 'helper-token'));
  const port = Number(process.env.PLUSET_HELPER_PORT || 48230);
  const here = `http://localhost:${port}`;
  // Reuse one already running: started for another app (Chrome and the Obsidian plugin each
  // start one; the first serves both) or in a terminal ("npm run helper"). Otherwise start our own.
  if (await helperAt(here, token)) {
    log(`Using the helper already running at ${here}.`);
    send({ type: 'ready', url: here, token, version: VERSION });
    watchShared(here, token, port);
    return;
  }
  await startOwn(token, port);
}

/** Starts the HTTP helper here, and tells the app where it is. */
async function startOwn(token, port) {
  const server = createHelper({ token, log });
  const at = await listen(server, port);
  const url = `http://localhost:${at}`;
  log(`Started (helper version ${VERSION}) at ${url}.`);
  send({ type: 'ready', url, token, version: VERSION });
  void findSoffice().then((bin) => log(bin ? `LibreOffice: ${bin}` : 'LibreOffice not found: PowerPoint slides are imported as text.'));
}

/**
 * The helper we're using belongs to another app's connection, and stops when that app closes:
 * then start our own, on the same port when it's free (else the other app's connection got it
 * first: use that one).
 */
export function watchShared(url, token, port, { every = 15_000, check = helperAt, start = startOwn } = {}) {
  let busy = false;
  const timer = setInterval(async () => {
    if (busy || (await check(url, token))) return;
    busy = true;
    // Give another connection noticing at the same moment a chance to go first.
    await new Promise((r) => setTimeout(r, Math.random() * 2000));
    if (await check(url, token)) return void (busy = false);
    clearInterval(timer);
    log(`The helper at ${url} stopped; starting this one.`);
    await start(token, port).catch((e) => {
      log(`Couldn't start: ${e?.stack ?? e}`);
      send({ type: 'error', error: String(e?.message ?? e) });
    });
  }, every);
  timer.unref?.();
  return () => clearInterval(timer);
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  main().catch((e) => {
    log(`Couldn't start: ${e?.stack ?? e}`);
    send({ type: 'error', error: String(e?.message ?? e) });
    process.exit(1);
  });
}
