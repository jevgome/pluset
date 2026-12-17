// The AI side of "Ask about a selection": the request made from a question about a selection or
// a page, and its streamed answer. Used by the extension's service worker (service.ts) and, in the
// page itself, by the Obsidian plugin.

import { AiError, type ContentPart } from '../ai/provider';
import { createProvider, loadSettings, modelInfo } from '../ai/settings';
import { toBase64 } from '../ai/studyGuide';
import { scenePrompt } from '../scene/prompt';
import type { AskQuestion } from './messages';

export const ASK_SYSTEM = `You are a patient tutor. A student studying from their course material (an interactive zyBooks textbook, their course's HuskyCT pages and files, or study notes, practice problems and solutions made from them) selected part of their screen, or chose the whole page they're on, and asked a question about it.

Answer the question about the selection directly and clearly:
- Use the selection, the page text and any attached files as the main source, with the material's notation and terms.
- Explain the reasoning step by step when the question is about how or why (a derivation, a solution step, where a number came from). Reference specific parts of the selection.
- You may use general knowledge to explain, but don't contradict the material; if something you add goes beyond what the material shows, say so briefly.
- If the selection doesn't contain what the question is about, say what you can see and answer as well as you can.
- Keep it as short as a good answer allows; no preamble.

Format the answer with short paragraphs, using only the HTML tags <p>, <b>, <i>, <ul>, <ol>, <li>, <sub>, <sup>, and <scene> for a figure (below). Math in LaTeX: \\( ... \\) inline and \\[ ... \\] for display. No Markdown.

${scenePrompt()}`;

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

/** Answers `q`, passing each piece of the answer to `onText` as it is written. */
/**
 * Answers `q`, passing each piece of the answer to `onText` as it is written. `screenshotHint` says
 * how to get a screenshot included (used when there's nothing else to go on).
 */
export async function askQuestion(q: AskQuestion, onText: (piece: string) => void, signal: AbortSignal, screenshotHint: () => Promise<string>): Promise<{ answer: string; model: string }> {
  const settings = await loadSettings();
  const provider = createProvider(settings);
  const vision = modelInfo(settings, settings.generatorModel)?.vision ?? false;
  if (q.screenshotOnly && !(vision && q.image)) {
    throw new Error('Only the screenshot was to be sent, but there is none to send (or the model can’t see images). Turn on “Include” in the Ask window to send the page’s text.');
  }
  if (!q.text.trim() && !q.context.trim() && !q.files?.some((f) => f.text) && !(vision && (q.image || q.images.length))) {
    throw new Error(`No text could be read from that selection and there is no screenshot. ${await screenshotHint()}; or select an area with text.`);
  }
  const res = await provider.streamText({
    model: settings.generatorModel,
    system: ASK_SYSTEM,
    content: await askContent(q, vision),
    maxTokens: 12000,
    effort: 'medium',
    onText,
    signal,
  });
  const text = res.text.trim().replace(/^```[a-z]*\n?/i, '').replace(/\n?```$/, '').trim();
  if (!text) throw new AiError('bad_output', 'The AI returned an empty answer. Try again.');
  return { answer: text, model: res.model };
}

