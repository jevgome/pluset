// Service-worker side of "Ask about a selection": screenshots the selected box of the
// visible tab and answers questions about it with the AI model chosen in AI settings.
// Runs here (not in the page) because the Claude Code helper only accepts requests
// from the extension itself.

import { AiError, type ContentPart } from '../ai/provider';
import { createProvider, loadSettings, modelInfo } from '../ai/settings';
import { toBase64 } from '../ai/studyGuide';
import { ASK_PORT, type AskMessage, type AskQuestion, type AskUpdate, type CaptureResponse } from './messages';

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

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
      error: /permission|activeTab|all_urls/i.test(why) ? 'start with Alt+Shift+A instead of the button to include one' : why,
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

export const ASK_SYSTEM = `You are a patient tutor. A student studying from their course material (an interactive zyBooks textbook, or study notes, practice problems and solutions made from it) selected part of their screen and asked a question about it.

Answer the question about the selection directly and clearly:
- Use the selection and the surrounding page text as the main source, with the book's notation and terms.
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

/** The request content for a question (exported for tests). */
export async function askContent(q: AskQuestion, vision: boolean): Promise<ContentPart[]> {
  const parts: ContentPart[] = [];
  if (vision && q.image) {
    const data = q.image.replace(/^data:image\/png;base64,/, '');
    parts.push({ type: 'text', text: 'Screenshot of the part of the screen the student selected:' }, { type: 'image', mediaType: 'image/png', data });
  } else if (vision && q.images.length) {
    const fetched = (await Promise.all(q.images.slice(0, 4).map(fetchImage))).filter((p): p is ContentPart => p !== null);
    if (fetched.length) parts.push({ type: 'text', text: 'Images inside the selection:' }, ...fetched);
  }
  const lines = [
    `Page: ${q.page.title}`,
    q.context ? `<surrounding_page_text>\n${q.context.slice(0, 12_000)}\n</surrounding_page_text>` : '',
    `<selection_text>\n${q.text || '(no text could be read from the selection' + (vision && q.image ? '; see the screenshot' : '') + ')'}\n</selection_text>`,
    q.history.length
      ? `Earlier questions about this selection:\n${q.history.map((t, i) => `Q${i + 1}: ${t.question}\nA${i + 1}: ${t.answer}`).join('\n\n')}`
      : '',
    `The student's question: ${q.question}`,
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
  if (!q.text.trim() && !(vision && (q.image || q.images.length))) {
    throw new Error('No text could be read from that selection and there is no screenshot. Start with Alt+Shift+A so a screenshot is included, or select an area with text.');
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

export function registerAskService(): void {
  chrome.runtime.onMessage.addListener((msg: AskMessage, sender, sendResponse) => {
    if (msg?.type === 'pluset:ask:capture') {
      capture(msg, sender.tab).then(sendResponse, (e) => sendResponse({ ok: false, error: message(e) }));
      return true;
    }
    return false;
  });

  chrome.runtime.onConnect.addListener((port) => {
    if (port.name === ASK_PORT) onAskConnection(port);
  });

  // The keyboard shortcut also grants a screenshot of the tab (activeTab).
  chrome.commands.onCommand.addListener((command, tab) => {
    if (command !== 'ask-about-selection' || tab?.id === undefined) return;
    const start = { type: 'pluset:ask:start' as const, tabId: tab.id };
    chrome.tabs.sendMessage(tab.id, start).catch(() => {}); // zyBooks pages (content script)
    chrome.runtime.sendMessage(start).catch(() => {}); // the app (extension page)
  });
}
