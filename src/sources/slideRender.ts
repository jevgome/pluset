// Shows PowerPoint slides as they look in PowerPoint: the Pluset helper converts the file to
// PDF with LibreOffice, and each page becomes an image of the slide. Without the helper (or
// LibreOffice), slides are imported as text and pictures instead.

import { DEFAULT_HELPER_URL } from '../ai/claudeCode';
import { loadSettings } from '../ai/settings';
import type { FileUnit } from './fileUnits';

export interface SlideConverter {
  url: string;
  token: string;
  /**
   * Draws slides with the Windows fonts they use: 0 no, 1 yes (helper version 6), 2 yes, reliably
   * (version 7: before it, decks could be labeled as drawn with them when they weren't).
   */
  fonts: number;
}

const CHECK_EVERY = 60_000;
let checked: { at: number; converter: Promise<SlideConverter | null> } | null = null;

async function find(): Promise<SlideConverter | null> {
  try {
    const s = await loadSettings();
    const token = s.apiKeys['claude-code']?.trim();
    if (!token) return null;
    const url = (s.helperUrl || DEFAULT_HELPER_URL).replace(/\/+$/, '');
    const res = await fetch(`${url}/health`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(3000) });
    const body = (await res.json().catch(() => ({}))) as { convert?: boolean; fonts?: boolean | number };
    return res.ok && body.convert ? { url, token, fonts: Number(body.fonts ?? 0) } : null;
  } catch {
    return null;
  }
}

/** The helper, if it's set up, running and has LibreOffice; checked at most once a minute. */
export function slideConverter(): Promise<SlideConverter | null> {
  if (!checked || Date.now() - checked.at > CHECK_EVERY) checked = { at: Date.now(), converter: find() };
  return checked.converter;
}

/**
 * How well a deck was drawn, best last: as text; drawn (slides2: the current layout); drawn with
 * the Windows fonts it uses (slides3, which an older helper could claim wrongly; slides4); and
 * with its words selectable on the slides (slides5). A synced deck is redone when it can be drawn
 * better.
 */
const MODES = ['text', 'slides2', 'slides3', 'slides4', 'slides5'];
const rank = (mode: string) => MODES.indexOf(mode);

/** How a .pptx would be imported right now. */
export async function slideMode(): Promise<string> {
  const c = await slideConverter();
  return !c ? 'text' : (['slides2', 'slides3', 'slides5'][c.fonts] ?? 'slides5');
}

/**
 * Versioning for a synced .pptx whose file fingerprint is `base`: the version also says how it
 * was drawn. A deck already drawn at least as well as `mode` can now is kept (so a sync while the
 * helper isn't running changes nothing), and the stored version says what actually happened, so a
 * deck that failed to draw is tried again.
 */
export function slideVersion(base: string, mode: string, sep = '|') {
  const prefix = `${base}${sep}`;
  return {
    version: prefix + mode,
    keep: (old: string) => old.startsWith(prefix) && rank(old.slice(prefix.length)) >= rank(mode),
    settle: (unit: FileUnit) => prefix + (unit.drawn ? mode : 'text'),
  };
}

/** The PowerPoint file as a PDF, one page per slide (hidden slides left out). */
export async function pptxToPdf(c: SlideConverter, file: Blob): Promise<ArrayBuffer> {
  const res = await fetch(`${c.url}/v1/convert`, {
    method: 'POST',
    headers: { authorization: `Bearer ${c.token}`, 'content-type': 'application/octet-stream' },
    body: file,
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(body.error ?? `The helper answered with HTTP ${res.status}.`);
  }
  return res.arrayBuffer();
}
