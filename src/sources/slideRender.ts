// Shows PowerPoint slides as they look in PowerPoint: the Pluset helper converts the file to
// PDF with LibreOffice, and each page becomes an image of the slide. Without the helper (or
// LibreOffice), slides are imported as text and pictures instead.

import { DEFAULT_HELPER_URL } from '../ai/claudeCode';
import { loadSettings } from '../ai/settings';
import type { FileUnit } from './fileUnits';

export interface SlideConverter {
  url: string;
  token: string;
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
    const body = (await res.json().catch(() => ({}))) as { convert?: boolean };
    return res.ok && body.convert ? { url, token } : null;
  } catch {
    return null;
  }
}

/** The helper, if it's set up, running and has LibreOffice; checked at most once a minute. */
export function slideConverter(): Promise<SlideConverter | null> {
  if (!checked || Date.now() - checked.at > CHECK_EVERY) checked = { at: Date.now(), converter: find() };
  return checked.converter;
}

/** Drawn slides; the number changes when they're laid out differently, so they're redone once. */
const DRAWN = 'slides3'; // 3: drawn with the Windows fonts the slides use

/** How a .pptx would be imported right now: drawn slides or "text". */
export async function slideMode(): Promise<string> {
  return (await slideConverter()) ? DRAWN : 'text';
}

/**
 * Versioning for a synced .pptx whose file fingerprint is `base`: the version also says how it
 * was imported, so slides imported as text are redone once they can be drawn. Drawn slides are
 * kept as they are when they can't be drawn right now (the helper isn't running), and the
 * stored version says what actually happened, so a deck that failed to draw is tried again.
 */
export function slideVersion(base: string, mode: string, sep = '|') {
  return {
    version: `${base}${sep}${mode}`,
    keep: (old: string) => old === `${base}${sep}${DRAWN}`,
    settle: (unit: FileUnit) => `${base}${sep}${unit.drawn ? DRAWN : 'text'}`,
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
