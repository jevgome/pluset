// HuskyCT in Obsidian on a computer: Pluset's own HuskyCT login (electronSession.ts), so HuskyCT's
// files sync here as they do in the browser extension.

import type { HuskyAccess } from '../src/huskyct/api';
import { HUSKYCT_HOSTS, signedIn } from '../src/huskyct/api';
import { electron, keepCookies, partitionFetch, sessionFor } from './electronSession';

const PARTITION = 'persist:pluset-huskyct';
const START = `${HUSKYCT_HOSTS[0]}/`;

export const obsidianHuskyAccess: HuskyAccess = {
  fetch: partitionFetch(PARTITION, 'HuskyCT'),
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
  const ses = sessionFor(PARTITION, 'HuskyCT');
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
