// HuskyCT in Obsidian on a computer: Pluset's own HuskyCT login, kept in an Electron session of
// its own (the student signs in once, in a HuskyCT window). Requests go through Node with that
// session's cookies, as a browser would send them, so HuskyCT's files sync here as they do in
// the browser extension. Not on a phone or tablet: no Electron there.

import type { HuskyAccess } from '../src/huskyct/api';
import { HUSKYCT_HOSTS, signedIn } from '../src/huskyct/api';

declare const require: (id: string) => unknown;

const PARTITION = 'persist:pluset-huskyct';
const START = `${HUSKYCT_HOSTS[0]}/`;
/** Cookies the server meant for this browser session only are kept this long, so a restart keeps the login. */
const KEEP_MS = 7 * 24 * 3600_000;

interface Cookie {
  name: string;
  value: string;
  domain?: string;
  hostOnly?: boolean;
  path?: string;
  secure?: boolean;
  httpOnly?: boolean;
  session?: boolean;
  expirationDate?: number;
  sameSite?: string;
}
interface CookieDetails extends Omit<Cookie, 'hostOnly' | 'session'> {
  url: string;
}
interface Session {
  cookies: { get(filter: { url?: string }): Promise<Cookie[]>; set(details: CookieDetails): Promise<void> };
  getUserAgent(): string;
  setUserAgent(ua: string): void;
}
interface Window {
  loadURL(url: string): Promise<void>;
  isDestroyed(): boolean;
  close(): void;
  show(): void;
  focus(): void;
}
interface Remote {
  session: { fromPartition(p: string): Session };
  BrowserWindow: new (o: object) => Window;
}

let remote: Remote | null | undefined;
function electron(): Remote | null {
  if (remote === undefined) {
    try {
      const e = require('electron') as { remote?: Remote };
      remote = e.remote ?? (require('@electron/remote') as Remote);
    } catch {
      remote = null;
    }
  }
  return remote;
}

let session: Session | null = null;
function huskySession(): Session {
  if (session) return session;
  const r = electron();
  if (!r) throw new Error('Obsidian doesn’t allow a HuskyCT login here.');
  session = r.session.fromPartition(PARTITION);
  // A plain Chrome: without Obsidian's and Electron's names, which some sign-in pages turn away.
  session.setUserAgent(userAgent(session.getUserAgent()));
  return session;
}

export const userAgent = (ua: string) => ua.replace(/\s(obsidian|Electron)\/\S+/gi, '');

/* ---------- Cookies ---------- */

const cookieHeader = (cookies: Cookie[]) => cookies.map((c) => `${c.name}=${c.value}`).join('; ');

/** A Set-Cookie header as Electron's cookie details, for `url`. */
export function parseSetCookie(header: string, url: string, now = Date.now()): CookieDetails | null {
  const [pair, ...attrs] = header.split(';');
  const eq = pair!.indexOf('=');
  if (eq <= 0) return null;
  const out: CookieDetails = { url, name: pair!.slice(0, eq).trim(), value: pair!.slice(eq + 1).trim() };
  let maxAge: number | null = null;
  for (const a of attrs) {
    const i = a.indexOf('=');
    const k = (i < 0 ? a : a.slice(0, i)).trim().toLowerCase();
    const v = i < 0 ? '' : a.slice(i + 1).trim();
    if (k === 'domain' && v) out.domain = v.startsWith('.') ? v : `.${v}`;
    else if (k === 'path' && v.startsWith('/')) out.path = v;
    else if (k === 'secure') out.secure = true;
    else if (k === 'httponly') out.httpOnly = true;
    else if (k === 'samesite') out.sameSite = v.toLowerCase() === 'none' ? 'no_restriction' : v.toLowerCase() === 'strict' ? 'strict' : 'lax';
    else if (k === 'max-age' && /^-?\d+$/.test(v)) maxAge = Number(v);
    else if (k === 'expires') {
      const t = Date.parse(v);
      if (!Number.isNaN(t)) out.expirationDate = t / 1000;
    }
  }
  if (maxAge !== null) out.expirationDate = now / 1000 + maxAge;
  // A cookie for this browser session only: kept a while, so it outlives a restart.
  out.expirationDate ??= (now + KEEP_MS) / 1000;
  return out;
}

async function storeCookies(ses: Session, url: string, headers: string[] | undefined): Promise<void> {
  for (const h of headers ?? []) {
    const c = parseSetCookie(h, url);
    if (c) await ses.cookies.set(c).catch(() => {}); // one the session refuses (wrong domain) is skipped
  }
}

/** Makes the session's browser-session cookies (the sign-in's) last past a restart. */
async function keepCookies(ses: Session): Promise<void> {
  const until = (Date.now() + KEEP_MS) / 1000;
  for (const c of await ses.cookies.get({})) {
    if (!c.session || !c.domain) continue;
    const host = c.domain.replace(/^\./, '');
    await ses.cookies
      .set({
        url: `${c.secure ? 'https' : 'http'}://${host}${c.path ?? '/'}`,
        name: c.name,
        value: c.value,
        ...(c.hostOnly ? {} : { domain: c.domain }),
        path: c.path,
        secure: c.secure,
        httpOnly: c.httpOnly,
        sameSite: c.sameSite,
        expirationDate: until,
      })
      .catch(() => {});
  }
}

/* ---------- Requests ---------- */

interface Node {
  https: typeof import('node:https');
  zlib: typeof import('node:zlib');
}
const node = (): Node => ({ https: require('node:https') as Node['https'], zlib: require('node:zlib') as Node['zlib'] });

interface Answer {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: Uint8Array;
}

function get(url: URL, headers: Record<string, string>, signal?: AbortSignal): Promise<Answer> {
  const { https, zlib } = node();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new DOMException('Aborted', 'AbortError'));
    const req = https.get(url, { headers }, (res) => {
      const parts: Buffer[] = [];
      res.on('data', (b: Buffer) => parts.push(b));
      res.on('error', reject);
      res.on('end', () => {
        let body: Buffer = Buffer.concat(parts);
        try {
          const enc = String(res.headers['content-encoding'] ?? '').toLowerCase();
          if (enc === 'gzip') body = zlib.gunzipSync(body);
          else if (enc === 'deflate') body = zlib.inflateSync(body);
          else if (enc === 'br') body = zlib.brotliDecompressSync(body);
        } catch (e) {
          return reject(e);
        }
        resolve({ status: res.statusCode ?? 0, headers: res.headers, body: new Uint8Array(body.buffer, body.byteOffset, body.byteLength) });
      });
    });
    req.on('error', reject);
    signal?.addEventListener('abort', () => {
      req.destroy();
      reject(new DOMException('Aborted', 'AbortError'));
    });
  });
}

/** GET with the HuskyCT session's cookies, following redirects (HuskyCT's files are on Blackboard's file hosts). */
async function huskyFetch(url: string, init: { signal?: AbortSignal; headers: Record<string, string> }): Promise<Response> {
  const ses = huskySession();
  const ua = userAgent(ses.getUserAgent());
  let at = new URL(url);
  for (let hops = 0; hops < 10; hops++) {
    if (at.protocol !== 'https:') throw new Error('HuskyCT sent Pluset to an address that isn’t secure.');
    const cookies = await ses.cookies.get({ url: at.href });
    const answer = await get(
      at,
      { ...init.headers, 'user-agent': ua, 'accept-encoding': 'gzip, deflate, br', ...(cookies.length ? { cookie: cookieHeader(cookies) } : {}) },
      init.signal,
    );
    const set = answer.headers['set-cookie'];
    await storeCookies(ses, at.href, Array.isArray(set) ? set : set ? [set] : undefined);
    const location = answer.headers.location;
    if (answer.status >= 300 && answer.status < 400 && typeof location === 'string') {
      at = new URL(location, at);
      continue;
    }
    const headers = new Headers();
    for (const [k, v] of Object.entries(answer.headers)) {
      if (v === undefined || k === 'set-cookie' || k === 'content-encoding' || k === 'content-length') continue;
      for (const one of Array.isArray(v) ? v : [v]) headers.append(k, one);
    }
    const empty = [101, 204, 205, 304].includes(answer.status);
    return new Response(empty ? null : (answer.body as BodyInit), { status: answer.status, headers });
  }
  throw new Error('HuskyCT redirected too many times.');
}

export const obsidianHuskyAccess: HuskyAccess = {
  fetch: huskyFetch,
  loginHint: 'Sign in to HuskyCT again: open this class’s HuskyCT source in Settings and use “Sign in to HuskyCT”.',
};

/* ---------- Signing in ---------- */

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Opens HuskyCT in a window of Pluset's HuskyCT session and waits until the student is signed in
 * (then closes it): true, or false if they closed the window first. `quietly`: a hidden window
 * that gives up after a while, for when the university's sign-in still remembers the student.
 */
async function openSignIn(quietly: boolean): Promise<boolean> {
  const r = electron();
  if (!r) throw new Error('Obsidian doesn’t allow a HuskyCT login here.');
  const ses = huskySession();
  const win = new r.BrowserWindow({
    width: 1000,
    height: 760,
    show: !quietly,
    title: 'Sign in to HuskyCT — Pluset',
    autoHideMenuBar: true,
    webPreferences: { partition: PARTITION, nodeIntegration: false, contextIsolation: true, sandbox: true },
  });
  void win.loadURL(START).catch(() => {});
  const until = Date.now() + (quietly ? 25_000 : 15 * 60_000);
  try {
    while (Date.now() < until) {
      await wait(2000);
      if (win.isDestroyed()) return false;
      if (await signedIn().catch(() => false)) {
        await keepCookies(ses);
        return true;
      }
    }
    return false;
  } finally {
    if (!win.isDestroyed()) win.close();
  }
}

export const huskySignIn = () => openSignIn(false);
/** Signs in again without asking, if the university's sign-in still knows the student. */
export const huskySignInQuietly = () => openSignIn(true);
