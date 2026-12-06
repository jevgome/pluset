// Ask in the extension (zyBooks and HuskyCT pages, other sites, and the app page): the service
// worker takes the screenshot, reads the page's files, and asks the AI (src/ask/service.ts); the
// keyboard shortcut is Chrome's.

import { ASK_PORT, type AskMessage, type AskQuestion, type AskUpdate } from './messages';
import { startAskWith, type AskBackend, type AskHandle, type AskOptions } from './overlay';

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

const RELOAD_HINT = 'If you just reloaded the extension, reload this page.';

async function send<T>(msg: AskMessage): Promise<T> {
  try {
    return (await chrome.runtime.sendMessage(msg)) as T;
  } catch (e) {
    throw new Error(`${errorText(e)}\n${RELOAD_HINT}`);
  }
}

/**
 * Asks `q` over its own connection to the service worker. `onText` gets the whole answer so far
 * each time a piece arrives. Calling the returned cancel closes the connection, which stops the request.
 */
function askStreaming(q: AskQuestion, onText: (soFar: string) => void): { done: Promise<{ answer: string; model: string }>; cancel: () => void } {
  let port: chrome.runtime.Port;
  try {
    port = chrome.runtime.connect({ name: ASK_PORT });
  } catch (e) {
    return { done: Promise.reject(new Error(`${errorText(e)}\n${RELOAD_HINT}`)), cancel: () => {} };
  }
  let settled = false;
  let fail: (e: Error) => void = () => {};
  const done = new Promise<{ answer: string; model: string }>((resolve, reject) => {
    fail = reject;
    let soFar = '';
    port.onMessage.addListener((u: AskUpdate) => {
      if (u.type === 'text') onText((soFar += u.piece));
      else {
        settled = true;
        port.disconnect();
        if (u.type === 'done') resolve(u);
        else reject(new Error(u.error));
      }
    });
    port.onDisconnect.addListener(() => {
      if (!settled) reject(new Error(`The answer stopped before it finished. ${RELOAD_HINT}`));
      settled = true;
    });
  });
  port.postMessage(q);
  return {
    done,
    cancel: () => {
      if (settled) return;
      settled = true;
      port.disconnect();
      fail(new Error('Cancelled.'));
    },
  };
}

export interface ChromeAskOptions extends AskOptions {
  /** For extension pages: this page's tab ID, to ignore shortcut broadcasts meant for other tabs. */
  tabId?: () => Promise<number | undefined>;
}

export function chromeAskBackend(opts: ChromeAskOptions = {}): AskBackend {
  return {
    shortcut: () => send<string>({ type: 'pluset:ask:shortcut' }),
    noShortcutHint: 'Set a keyboard shortcut for it at chrome://extensions/shortcuts to include screenshots.',
    capture: (req) => send(req),
    files: (req) => send(req),
    ask: askStreaming,
    onStart(start) {
      chrome.runtime.onMessage.addListener((msg: AskMessage) => {
        if (msg?.type !== 'pluset:ask:start') return false;
        void (async () => {
          if (msg.tabId !== undefined && opts.tabId && (await opts.tabId()) !== msg.tabId) return;
          start();
        })();
        return false;
      });
    },
  };
}

/** Starts Ask on this page of the extension, or a page it runs in. */
export function startAsk(opts: ChromeAskOptions = {}): AskHandle | null {
  return startAskWith(chromeAskBackend(opts), opts);
}
