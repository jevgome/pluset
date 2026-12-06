// How the Obsidian plugin reaches the Pluset helper (the plugin build uses this in place of
// src/ai/helperLink.ts). It starts the helper the way Chrome does: with the launcher that
// "npm run helper:install" registered for Chrome, speaking the same native messaging protocol
// (a 4-byte length, then JSON), which tells it the helper's address and token. Requests go
// through Node, so Obsidian's page origin and CORS don't come into it.

// Node's modules exist only in Obsidian on a computer: they're loaded when first needed, never on
// a phone, where there's no helper (AI goes through the Claude API there).

import type { ChildProcess } from 'node:child_process';
import { Platform } from 'obsidian';
import { AiError } from '../src/ai/provider';

declare const require: (id: string) => unknown;
type Node = {
  cp: typeof import('node:child_process');
  fs: typeof import('node:fs');
  http: typeof import('node:http');
  os: typeof import('node:os');
  path: typeof import('node:path');
};
let nodeModules: Node | null = null;
/** Node's modules, on a computer. */
function node(): Node {
  nodeModules ??= {
    cp: require('node:child_process') as Node['cp'],
    fs: require('node:fs') as Node['fs'],
    http: require('node:http') as Node['http'],
    os: require('node:os') as Node['os'],
    path: require('node:path') as Node['path'],
  };
  return nodeModules;
}

export const NATIVE_HOST = 'com.pluset.helper';
export const DEFAULT_HELPER_URL = 'http://localhost:48230';
export const HELPER_RESTART = 'turn Pluset off and on in Obsidian’s Community plugins settings';
export const HELPER_UNREACHABLE = `Couldn’t reach the Pluset helper. To start it again, ${HELPER_RESTART}; if it was never set up on this computer, run "npm run helper:install" in the Pluset project folder once.`;

export interface HelperAccess {
  url: string;
  token: string;
}

type NativeResult = HelperAccess | { error: string };

export interface ManualHelper {
  helperUrl?: string;
  token?: string;
}

/** Where "npm run helper:install" put the launcher's registration, per system. */
function registrations(): string[] {
  const { os, path } = node();
  const join = path.join;
  const homedir = os.homedir;
  const file = `${NATIVE_HOST}.json`;
  if (process.platform === 'win32') return [join(process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local'), 'Pluset', file)];
  const browsers =
    process.platform === 'darwin'
      ? [['Library', 'Application Support', 'Google', 'Chrome'], ['Library', 'Application Support', 'Microsoft Edge'], ['Library', 'Application Support', 'BraveSoftware', 'Brave-Browser'], ['Library', 'Application Support', 'Chromium']]
      : [['.config', 'google-chrome'], ['.config', 'microsoft-edge'], ['.config', 'BraveSoftware', 'Brave-Browser'], ['.config', 'chromium']];
  return browsers.map((b) => join(homedir(), ...b, 'NativeMessagingHosts', file));
}

/** The launcher Chrome would run to start the helper, or null if it isn't set up here. */
export function findLauncher(): string | null {
  const { existsSync, readFileSync } = node().fs;
  for (const f of registrations()) {
    try {
      const path = (JSON.parse(readFileSync(f, 'utf8')) as { path?: string }).path;
      if (path && existsSync(path)) return path;
    } catch {
      /* not registered for this browser */
    }
  }
  return null;
}

let child: ChildProcess | null = null;
let starting: Promise<NativeResult> | null = null;
/** The helper's address and token, as it last said. */
let latest: HelperAccess | null = null;

/** Starts the helper (once; again if it stopped), and says where it is. */
function connect(): Promise<NativeResult> {
  starting ??= new Promise<NativeResult>((resolve) => {
    if (!Platform.isDesktopApp) return resolve({ error: 'the helper runs only on a computer' });
    const { spawn } = node().cp;
    const launcher = findLauncher();
    if (!launcher) {
      starting = null;
      return resolve({ error: 'the helper isn’t set up on this computer' });
    }
    // Windows runs the launcher (a .bat) through cmd, as Chrome does.
    const proc =
      process.platform === 'win32'
        ? spawn(`"${launcher}"`, ['app://obsidian.md'], { shell: true, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] })
        : spawn(launcher, ['app://obsidian.md'], { stdio: ['pipe', 'pipe', 'ignore'] });
    child = proc;
    let settled = false;
    const settle = (r: NativeResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(r);
    };
    // A first start in WSL can take a while (WSL itself starting).
    const timer = setTimeout(() => {
      settle({ error: 'the helper didn’t start within 45 seconds' });
      stopHelper();
    }, 45_000);
    let buffered = Buffer.alloc(0);
    proc.stdout!.on('data', (chunk: Buffer) => {
      buffered = Buffer.concat([buffered, chunk]);
      while (buffered.length >= 4) {
        const size = buffered.readUInt32LE(0);
        if (buffered.length < 4 + size) break;
        const body = buffered.subarray(4, 4 + size).toString('utf8');
        buffered = buffered.subarray(4 + size);
        let m: { type?: string; url?: string; token?: string; error?: string };
        try {
          m = JSON.parse(body);
        } catch {
          continue;
        }
        // It says again if it had to start the helper anew (the one it used stopped).
        if (m.type === 'ready' && m.url && m.token) settle((latest = { url: m.url, token: m.token }));
        else if (m.type === 'error') settle({ error: m.error ?? 'the helper couldn’t start' });
      }
    });
    proc.on('error', (e) => settle({ error: e.message }));
    proc.on('exit', () => {
      settle({ error: 'the helper stopped' });
      if (child === proc) {
        child = null;
        starting = null;
        latest = null;
      }
    });
  });
  return starting;
}

/** Stops the helper this plugin started (when the plugin is turned off or Obsidian quits). */
export function stopHelper(): void {
  const proc = child;
  child = null;
  starting = null;
  latest = null;
  if (!proc) return;
  // Closing its input is how Chrome stops it too: the helper exits on its own.
  proc.stdin?.end();
  setTimeout(() => proc.exitCode === null && proc.kill(), 3000);
}

/** The helper this plugin starts, or why it couldn't. */
export async function nativeHelper(): Promise<NativeResult> {
  const r = await connect();
  return latest ?? r;
}

/** Where the helper is: the one the plugin starts, else one whose token is typed into AI settings. */
export async function helperAccess(manual: ManualHelper): Promise<HelperAccess> {
  const token = manual.token?.trim();
  if (token) return { url: (manual.helperUrl || DEFAULT_HELPER_URL).replace(/\/+$/, ''), token };
  const native = await nativeHelper();
  if ('url' in native) return native;
  if (!Platform.isDesktopApp) throw new AiError('network', 'Claude Code works through the Pluset helper on a computer. On this phone or tablet, choose “Claude API” in AI settings and add an API key.');
  throw new AiError(
    'network',
    `The Pluset helper isn’t available (${native.error}). On this computer, run "npm run helper:install" in the Pluset project folder once (it needs Chrome with the Pluset extension), then ${HELPER_RESTART}. Or choose “Claude API” in AI settings.`,
  );
}

/** A request to the helper, sent with Node's http (streams the answer like fetch). */
export const helperFetch: typeof fetch = (input, init = {}) =>
  new Promise<Response>((resolve, reject) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const signal = init.signal;
    const aborted = () => new DOMException('The request was cancelled.', 'AbortError');
    if (signal?.aborted) return reject(aborted());
    const headers: Record<string, string> = {};
    new Headers(init.headers).forEach((v, k) => (headers[k] = v));
    const req = node().http.request(url, { method: init.method ?? 'GET', headers }, (res) => {
      let controller!: ReadableStreamDefaultController<Uint8Array>;
      const body = new ReadableStream<Uint8Array>({
        start: (c) => void (controller = c),
        cancel: () => void res.destroy(),
      });
      res.on('data', (d: Buffer) => controller.enqueue(new Uint8Array(d)));
      res.on('end', () => controller.close());
      res.on('error', (e) => controller.error(signal?.aborted ? aborted() : e));
      const out = new Headers();
      for (const [k, v] of Object.entries(res.headers)) if (v !== undefined) out.set(k, Array.isArray(v) ? v.join(', ') : v);
      const status = res.statusCode ?? 500;
      resolve(new Response(status === 204 || status === 304 ? null : body, { status, statusText: res.statusMessage, headers: out }));
    });
    signal?.addEventListener('abort', () => req.destroy(aborted()), { once: true });
    req.on('error', (e) => reject(signal?.aborted ? aborted() : e));
    const b = init.body;
    if (b === undefined || b === null) req.end();
    else if (typeof b === 'string') req.end(b);
    else if (b instanceof ArrayBuffer || ArrayBuffer.isView(b)) req.end(Buffer.from(b instanceof ArrayBuffer ? b : b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)));
    else if (b instanceof Blob) void b.arrayBuffer().then((ab) => req.end(Buffer.from(ab)), reject);
    else reject(new Error('Unsupported request body.'));
  });
