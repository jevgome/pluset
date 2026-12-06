// Service-worker side of "Ask about a selection": screenshots the selected box of the
// visible tab and answers questions about it with the AI model chosen in AI settings.
// Runs here (not in the page) because the Claude Code helper only accepts requests
// from the extension itself.

import { toBase64 } from '../ai/studyGuide';
import { HUSKYCT_HOSTS, pageFiles } from '../huskyct/api';
import type { OffscreenFilesRequest } from '../offscreen/main';
import { ensureOffscreen } from '../offscreen/open';
import { askQuestion } from './answer';
import { ASK_PORT, type AskFiles, type AskMessage, type AskQuestion, type AskUpdate, type CaptureResponse, type FilesResponse, type PageFile, type PageFileLink } from './messages';

export { ASK_SYSTEM, askContent } from './answer';

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** The keyboard shortcut Chrome has set for Ask ("" if none: Chrome skips one that clashes with its own). */
async function shortcut(): Promise<string> {
  const all = await chrome.commands.getAll().catch(() => []);
  return all.find((c) => c.name === 'ask-about-selection')?.shortcut ?? '';
}

/** How to start Ask so a screenshot can be taken. */
const startHint = async () => {
  const key = await shortcut();
  return key ? `start with ${key}` : 'set a shortcut for Pluset’s Ask at chrome://extensions/shortcuts and start with it';
};

/** The longest side of the cropped screenshot sent to the model, in pixels. */
const MAX_SIDE = 1600;

async function capture(msg: Extract<AskMessage, { type: 'pluset:ask:capture' }>, tab: chrome.tabs.Tab | undefined): Promise<CaptureResponse> {
  if (!tab?.windowId) return { ok: false, error: 'no tab to capture' };
  let shot: string;
  try {
    shot = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
  } catch (e) {
    const why = message(e);
    return {
      ok: false,
      error: /permission|activeTab|all_urls/i.test(why) ? `${await startHint()} instead of the button to include one` : why,
    };
  }
  const bitmap = await createImageBitmap(await (await fetch(shot)).blob());
  const scale = bitmap.width / Math.max(1, msg.viewportWidth);
  const sx = Math.max(0, Math.round(msg.box.left * scale));
  const sy = Math.max(0, Math.round(msg.box.top * scale));
  const sw = Math.min(bitmap.width - sx, Math.round(msg.box.width * scale));
  const sh = Math.min(bitmap.height - sy, Math.round(msg.box.height * scale));
  if (sw < 2 || sh < 2) return { ok: false, error: 'the selection is off screen' };
  const fit = Math.min(1, MAX_SIDE / Math.max(sw, sh));
  const canvas = new OffscreenCanvas(Math.round(sw * fit), Math.round(sh * fit));
  canvas.getContext('2d')!.drawImage(bitmap, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const png = await canvas.convertToBlob({ type: 'image/png' });
  return { ok: true, image: `data:image/png;base64,${toBase64(new Uint8Array(await png.arrayBuffer()))}` };
}

/** The service worker can be stopped while it waits on a long request; API calls keep it alive. */
function keepAlive(): () => void {
  const timer = setInterval(() => void chrome.runtime.getPlatformInfo(), 20_000);
  return () => clearInterval(timer);
}

/** Answers `q` (askQuestion), keeping the service worker alive meanwhile. */
async function answer(q: AskQuestion, onText: (piece: string) => void, signal: AbortSignal): Promise<{ answer: string; model: string }> {
  const stop = keepAlive();
  try {
    return await askQuestion(q, onText, signal, async () => `To include one, ${await startHint()}`);
  } finally {
    stop();
  }
}

/** One question per connection: the answer streams back on it, and closing it cancels the request. */
function onAskConnection(port: chrome.runtime.Port): void {
  const controller = new AbortController();
  let open = true;
  const post = (u: AskUpdate) => {
    if (open) port.postMessage(u);
  };
  port.onDisconnect.addListener(() => {
    open = false;
    controller.abort();
  });
  port.onMessage.addListener((q: AskQuestion) => {
    if (q?.type !== 'pluset:ask:question') return;
    answer(q, (piece) => post({ type: 'text', piece }), controller.signal).then(
      (r) => post({ type: 'done', ...r }),
      (e) => post({ type: 'error', error: message(e) }),
    );
  });
}

/** Links that can be read with the student's HuskyCT login (the extension may fetch only those). */
const readable = (l: PageFileLink) => {
  try {
    return HUSKYCT_HOSTS.includes(new URL(l.url).origin);
  } catch {
    return false;
  }
};

/** The text of the files attached to or linked from a page, read in the offscreen document. */
async function files(msg: AskFiles): Promise<FilesResponse> {
  const stop = keepAlive();
  try {
    let lookupError = '';
    const listed = await pageFiles(msg.url).catch((e) => {
      lookupError = message(e);
      return [];
    });
    const links: PageFileLink[] = [];
    const seen = new Set<string>();
    for (const l of [...listed, ...msg.links.filter(readable)]) {
      const key = l.url.replace(/[?#].*$/, '');
      if (seen.has(key) || links.length >= 8) continue;
      seen.add(key);
      links.push(l);
    }
    // Nothing found because HuskyCT couldn't be asked: say why, rather than "no files".
    if (!links.length) return lookupError ? { ok: false, error: lookupError } : { ok: true, files: [] };
    await ensureOffscreen();
    const req: OffscreenFilesRequest = { type: 'pluset:offscreen:files', links };
    const read = (await chrome.runtime.sendMessage(req)) as PageFile[] | undefined;
    return { ok: true, files: read ?? [] };
  } catch (e) {
    return { ok: false, error: message(e) };
  } finally {
    stop();
  }
}

export function registerAskService(): void {
  chrome.runtime.onMessage.addListener((msg: AskMessage, sender, sendResponse) => {
    if (msg?.type === 'pluset:ask:capture') {
      capture(msg, sender.tab).then(sendResponse, (e) => sendResponse({ ok: false, error: message(e) }));
      return true;
    }
    if (msg?.type === 'pluset:ask:shortcut') {
      shortcut().then(sendResponse, () => sendResponse(''));
      return true;
    }
    if (msg?.type === 'pluset:ask:files') {
      files(msg).then(sendResponse, (e) => sendResponse({ ok: false, error: message(e) }));
      return true;
    }
    return false;
  });

  chrome.runtime.onConnect.addListener((port) => {
    if (port.name === ASK_PORT) onAskConnection(port);
  });

  // The keyboard shortcut also grants a screenshot of the tab, and access to it (activeTab).
  chrome.commands.onCommand.addListener((command, tab) => {
    if (command !== 'ask-about-selection' || tab?.id === undefined) return;
    const start = { type: 'pluset:ask:start' as const, tabId: tab.id };
    chrome.runtime.sendMessage(start).catch(() => {}); // the app (extension page)
    void startInTab(tab, start);
  });
}

/**
 * Starts Ask in a web page: zyBooks and HuskyCT pages have it already (content scripts); on any
 * other site it's added now, without its button (the shortcut gives access to the tab).
 */
async function startInTab(tab: chrome.tabs.Tab, start: { type: 'pluset:ask:start'; tabId: number }): Promise<void> {
  const tabId = start.tabId;
  if (tab.url?.startsWith(chrome.runtime.getURL(''))) return; // the app: told above
  try {
    await chrome.tabs.sendMessage(tabId, start);
    return;
  } catch (e) {
    // Only add Ask when nothing in the page received the message.
    if (!/receiving end does not exist/i.test(message(e))) return;
  }
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      func: () => {
        (window as unknown as { plusetAskOptions?: unknown }).plusetAskOptions = { button: false, files: false };
      },
    });
    await chrome.scripting.executeScript({ target: { tabId }, files: ['ask.js'] });
    await chrome.tabs.sendMessage(tabId, start);
  } catch {
    // Pages no extension may change (chrome://, the Web Store, Chrome's PDF viewer).
  }
}
