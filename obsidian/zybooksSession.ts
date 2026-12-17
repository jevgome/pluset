// zyBooks in Obsidian on a computer: Pluset's own zyBooks login, kept in an Electron session of its
// own (electronSession.ts). zyBooks keeps its login in the page (localStorage), not in cookies, so
// Pluset reads it from a zyBooks page of that session: a window the student signs in with once,
// then a hidden one at each sync. Requests go through Node, as zyBooks only answers its own pages'
// requests in a browser. Not on a phone or tablet: no Electron there.

import type { ZyFetch } from '../src/zybooks/api';
import { bookFromUrl, scanLocalStorageForTokens } from '../src/zybooks/session';
import type { ZyLogin } from '../src/sources/zybooks';
import { electron, partitionFetch, sessionFor, type Window } from './electronSession';

const PARTITION = 'persist:pluset-zybooks';
const START = 'https://learn.zybooks.com/';
/** A login read lately is used again for this long (a sync asks for it once). */
const FRESH_MS = 10 * 60_000;

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
let cached: { tokens: string[]; at: number } | null = null;

/** The login tokens on the zyBooks page in `win`, best first ("auth_token" first). */
async function tokensIn(win: Window): Promise<string[]> {
  const found = ((await win.webContents.executeJavaScript(`(${scanLocalStorageForTokens.toString()})()`).catch(() => [])) ?? []) as { path: string; value: string }[];
  found.sort((a, b) => Number(/auth_token/i.test(b.path)) - Number(/auth_token/i.test(a.path)));
  return [...new Set(found.map((f) => f.value))];
}

/**
 * Opens zyBooks in a window of Pluset's zyBooks session and waits for its login: the tokens, and the
 * book open in it (null if the student closed it first). `quietly`: hidden, giving up after a while.
 * Shown, it waits until the student has opened a book (or a minute after signing in), for its code.
 */
async function openZyBooks(quietly: boolean): Promise<{ tokens: string[]; book: string | null } | null> {
  const r = electron();
  if (!r) throw new Error('Obsidian doesn’t allow a zyBooks login here.');
  sessionFor(PARTITION, 'zyBooks');
  const win = new r.BrowserWindow({
    width: 1100,
    height: 800,
    show: !quietly,
    title: 'Sign in to zyBooks — Pluset',
    autoHideMenuBar: true,
    webPreferences: { partition: PARTITION, nodeIntegration: false, contextIsolation: true, sandbox: true },
  });
  void win.loadURL(START).catch(() => {});
  const until = Date.now() + (quietly ? 20_000 : 15 * 60_000);
  let signedInAt = 0;
  try {
    while (Date.now() < until) {
      await wait(quietly ? 1000 : 1500);
      if (win.isDestroyed()) return null;
      const tokens = await tokensIn(win);
      const book = bookFromUrl(win.webContents.getURL());
      if (!tokens.length) continue;
      if (quietly || book) return { tokens, book };
      signedInAt ||= Date.now();
      if (Date.now() - signedInAt > 60_000) return { tokens, book: null };
    }
    return null;
  } finally {
    if (!win.isDestroyed()) win.close();
  }
}

export const obsidianZyLogin: ZyLogin = {
  async tokens() {
    if (cached && Date.now() - cached.at < FRESH_MS) return { tokens: cached.tokens };
    const got = await openZyBooks(true);
    cached = got?.tokens.length ? { tokens: got.tokens, at: Date.now() } : null;
    return { tokens: got?.tokens ?? [] };
  },
  async signIn() {
    const got = await openZyBooks(false);
    cached = got?.tokens.length ? { tokens: got.tokens, at: Date.now() } : null;
    return { signedIn: !!got?.tokens.length, book: got?.book ?? null };
  },
};

/** Requests to zyserver through Node, with the session's cookies (the login token goes in as zyGet puts it). */
const viaNode = partitionFetch(PARTITION, 'zyBooks');
export const obsidianZyFetch: ZyFetch = (url, init) => viaNode(url, { headers: { accept: 'application/json', ...(init.headers ?? {}) } });
