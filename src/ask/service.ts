// Service-worker side of "Ask about a selection": screenshots the selected box of the
// visible tab and answers questions about it with the AI model chosen in AI settings.
// Runs here (not in the page) because the Claude Code helper only accepts requests
// from the extension itself.

import { AiError, type ContentPart } from '../ai/provider';
import { createProvider, loadSettings, modelInfo } from '../ai/settings';
import { toBase64 } from '../ai/studyGuide';
import { HUSKYCT_HOSTS, pageFiles } from '../huskyct/api';
import type { OffscreenFilesRequest } from '../offscreen/main';
import { ensureOffscreen } from '../offscreen/open';
import { ASK_PORT, type AskFiles, type AskMessage, type AskQuestion, type AskUpdate, type CaptureResponse, type FilesResponse, type PageFile, type PageFileLink } from './messages';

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

export const ASK_SYSTEM = `You are a patient tutor. A student studying from their course material (an interactive zyBooks textbook, their course's HuskyCT pages and files, or study notes, practice problems and solutions made from them) selected part of their screen, or chose the whole page they're on, and asked a question about it.

Answer the question about the selection directly and clearly:
- Use the selection, the page text and any attached files as the main source, with the material's notation and terms.
- Explain the reasoning step by step when the question is about how or why (a derivation, a solution step, where a number came from). Reference specific parts of the selection.
- You may use general knowledge to explain, but don't contradict the material; if something you add goes beyond what the material shows, say so briefly.
- If the selection doesn't contain what the question is about, say what you can see and answer as well as you can.
- Keep it as short as a good answer allows; no preamble.

Format the answer with short paragraphs, using only the HTML tags <p>, <b>, <i>, <ul>, <ol>, <li>, <sub>, <sup>. Math in LaTeX: \\( ... \\) inline and \\[ ... \\] for display. No Markdown.`;

const MEDIA = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'] as const;

async function fetchImage(url: string): Promise<ContentPart | null> {
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    const blob = await res.blob();
    const mediaType = MEDIA.find((t) => t === blob.type);
    if (!mediaType || blob.size > 3_500_000) return null;
    return { type: 'image', mediaType, data: toBase64(new Uint8Array(await blob.arrayBuffer())) };
  } catch {
    return null;
  }
}

/** All the attached files' text sent with one question. */
const MAX_FILES_TEXT = 120_000;

/** The request content for a question (exported for tests). */
export async function askContent(q: AskQuestion, vision: boolean): Promise<ContentPart[]> {
  const parts: ContentPart[] = [];
  if (vision && q.image) {
    const data = q.image.replace(/^data:image\/png;base64,/, '');
    parts.push({ type: 'text', text: q.whole ? 'Screenshot of the page the student is looking at:' : 'Screenshot of the part of the screen the student selected:' }, { type: 'image', mediaType: 'image/png', data });
  } else if (vision && q.images.length) {
    const fetched = (await Promise.all(q.images.slice(0, 4).map(fetchImage))).filter((p): p is ContentPart => p !== null);
    if (fetched.length) parts.push({ type: 'text', text: 'Images inside the selection:' }, ...fetched);
  }
  let room = MAX_FILES_TEXT;
  const files = (q.files ?? [])
    .filter((f) => f.text)
    .map((f) => {
      const text = f.text.slice(0, Math.max(0, room));
      room -= text.length;
      return text ? `<attached_file name="${f.name.replace(/"/g, "'")}">\n${text}${text.length < f.text.length ? '\n[…cut off]' : ''}\n</attached_file>` : '';
    })
    .filter(Boolean);
  // The screenshot alone (the student turned off the page's text and files).
  if (q.screenshotOnly) {
    if (q.history.length) parts.push({ type: 'text', text: `Earlier questions about this:\n${q.history.map((t, i) => `Q${i + 1}: ${t.question}\nA${i + 1}: ${t.answer}`).join('\n\n')}` });
    if (q.question.trim()) parts.push({ type: 'text', text: `The student's question: ${q.question}` });
    return parts;
  }
  const lines = [
    `Page: ${q.page.title}`,
    q.whole
      ? `The student asked about the whole page.${q.context ? `\n<page_text>\n${q.context.slice(0, 40_000)}\n</page_text>` : ''}`
      : q.context
        ? `<surrounding_page_text>\n${q.context.slice(0, 12_000)}\n</surrounding_page_text>`
        : '',
    files.length ? `Files attached to or linked from the page:\n${files.join('\n')}` : '',
    q.whole
      ? `<visible_text>\n${q.text || '(none)'}\n</visible_text>`
      : `<selection_text>\n${q.text || '(no text could be read from the selection' + (vision && q.image ? '; see the screenshot' : '') + ')'}\n</selection_text>`,
    q.history.length
      ? `Earlier questions about this selection:\n${q.history.map((t, i) => `Q${i + 1}: ${t.question}\nA${i + 1}: ${t.answer}`).join('\n\n')}`
      : '',
    // No question typed (Enter alone): just the contents.
    q.question.trim() ? `The student's question: ${q.question}` : '',
  ];
  parts.push({ type: 'text', text: lines.filter(Boolean).join('\n\n') });
  return parts;
}

/** The service worker can be stopped while it waits on a long request; API calls keep it alive. */
function keepAlive(): () => void {
  const timer = setInterval(() => void chrome.runtime.getPlatformInfo(), 20_000);
  return () => clearInterval(timer);
}

/** Answers `q`, passing each piece of the answer to `onText` as it is written. */
async function answer(q: AskQuestion, onText: (piece: string) => void, signal: AbortSignal): Promise<{ answer: string; model: string }> {
  const settings = await loadSettings();
  const provider = createProvider(settings);
  const vision = modelInfo(settings, settings.generatorModel)?.vision ?? false;
  if (q.screenshotOnly && !(vision && q.image)) {
    throw new Error('Only the screenshot was to be sent, but there is none to send (or the model can’t see images). Turn on “Include” in the Ask window to send the page’s text.');
  }
  if (!q.text.trim() && !q.context.trim() && !q.files?.some((f) => f.text) && !(vision && (q.image || q.images.length))) {
    throw new Error(`No text could be read from that selection and there is no screenshot. To include one, ${await startHint()}; or select an area with text.`);
  }
  const stop = keepAlive();
  try {
    const res = await provider.streamText({
      model: settings.generatorModel,
      system: ASK_SYSTEM,
      content: await askContent(q, vision),
      maxTokens: 8000,
      effort: 'medium',
      onText,
      signal,
    });
    const text = res.text.trim().replace(/^```[a-z]*\n?/i, '').replace(/\n?```$/, '').trim();
    if (!text) throw new AiError('bad_output', 'The AI returned an empty answer. Try again.');
    return { answer: text, model: res.model };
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
