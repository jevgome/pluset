// How the extension reaches the Pluset helper (helper/). Normally Chrome starts it: the
// service worker connects to it as a native messaging host (registered once with
// "npm run helper:install"), which tells it the helper's address and token. A helper started
// by hand ("npm run helper") still works with the token pasted into AI settings.

import { AiError } from './provider';

/** The native messaging host's name (scripts/helper-service.mjs registers it). */
export const NATIVE_HOST = 'com.pluset.helper';
export const DEFAULT_HELPER_URL = 'http://localhost:48230';

/** Requests to the helper (the Obsidian plugin's build sends them through Node instead: obsidian/helperLink.ts). */
export const helperFetch: typeof fetch = (input, init) => fetch(input, init);

/** How to restart the helper, said after "out of date" and the like. */
export const HELPER_RESTART = 'reload Pluset at chrome://extensions to restart it';

/** Said when the helper doesn't answer. */
export const HELPER_UNREACHABLE = 'Couldn’t reach the Pluset helper. Reload Pluset at chrome://extensions to start it again; if it was never set up, run "npm run helper:install" in the project folder once.';

export interface HelperAccess {
  url: string;
  token: string;
}

type NativeResult = HelperAccess | { error: string };

/** Page → service worker: start the helper through Chrome if it isn't running, and say where it is. */
export interface HelperConnect {
  type: 'pluset:helper:connect';
}

/* ---------- Service worker side ---------- */

let connection: Promise<NativeResult> | null = null;

/**
 * Connects to the helper through Chrome (starting it), once; the connection stays open, which
 * keeps the helper and this service worker running. Service worker only.
 */
export function connectNativeHelper(): Promise<NativeResult> {
  connection ??= new Promise<NativeResult>((resolve) => {
    let port: chrome.runtime.Port;
    try {
      port = chrome.runtime.connectNative(NATIVE_HOST);
    } catch (e) {
      connection = null;
      return resolve({ error: e instanceof Error ? e.message : String(e) });
    }
    let settled = false;
    const settle = (r: NativeResult) => {
      if (settled) return;
      settled = true;
      resolve(r);
    };
    // A first start in WSL can take a while (WSL itself starting).
    const timer = setTimeout(() => {
      settle({ error: 'the helper didn’t start within 45 seconds' });
      port.disconnect();
      connection = null;
    }, 45_000);
    port.onMessage.addListener((m: { type?: string; url?: string; token?: string; error?: string }) => {
      if (m?.type === 'ready' && m.url && m.token) {
        clearTimeout(timer);
        settle({ url: m.url, token: m.token });
      } else if (m?.type === 'error') {
        clearTimeout(timer);
        settle({ error: m.error ?? 'the helper couldn’t start' });
      }
    });
    port.onDisconnect.addListener(() => {
      clearTimeout(timer);
      // E.g. "Specified native messaging host not found." when it isn't registered.
      settle({ error: chrome.runtime.lastError?.message ?? 'the helper stopped' });
      connection = null;
    });
  });
  return connection;
}

/** Answers pages asking for the helper (service worker). */
export function registerHelperLink(): void {
  chrome.runtime.onMessage.addListener((msg: HelperConnect, _sender, sendResponse) => {
    if (msg?.type !== 'pluset:helper:connect') return false;
    connectNativeHelper().then(sendResponse, (e) => sendResponse({ error: String(e) }));
    return true;
  });
  // Start it with the browser, so the first request doesn't wait for it.
  chrome.runtime.onStartup.addListener(() => void connectNativeHelper());
  chrome.runtime.onInstalled.addListener(() => void connectNativeHelper());
}

/* ---------- Anywhere in the extension ---------- */

/** The service worker is the extension's only context without a document. */
const inServiceWorker = () => typeof document === 'undefined';

/** The helper started by Chrome, or why it couldn't be. */
export async function nativeHelper(): Promise<NativeResult> {
  if (inServiceWorker()) return connectNativeHelper();
  try {
    const msg: HelperConnect = { type: 'pluset:helper:connect' };
    return ((await chrome.runtime.sendMessage(msg)) as NativeResult | undefined) ?? { error: 'no answer from the extension' };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}

/** A hand-started helper's address and token, as typed into AI settings. */
export interface ManualHelper {
  helperUrl?: string;
  token?: string;
}

/**
 * Where the helper is: the one Chrome starts, else a hand-started one whose token is in AI
 * settings. Throws with what to do when there's neither.
 */
export async function helperAccess(manual: ManualHelper): Promise<HelperAccess> {
  const native = await nativeHelper();
  if ('url' in native) return native;
  const token = manual.token?.trim();
  if (token) return { url: (manual.helperUrl || DEFAULT_HELPER_URL).replace(/\/+$/, ''), token };
  throw new AiError(
    'network',
    `The Pluset helper isn’t set up. In the Pluset project folder, run "npm run helper:install" once, then reload Pluset at chrome://extensions. (${native.error})`,
  );
}
