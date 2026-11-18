// Shows study-note summaries of the ticked sections as one document, at the detail
// level chosen with a slider, generating (one request per section) any that aren't
// saved at that level yet. Each level is saved separately. The document can be
// downloaded as a PDF (print dialog) or a self-contained HTML file.

import katex from 'katex';
import docCss from './summary.css?inline';
import { AiError } from '../ai/provider';
import { findImage } from '../ai/generate';
import { mapLimited } from '../ai/parallel';
import { createProvider, loadSettings, modelInfo } from '../ai/settings';
import {
  DETAIL_LEVELS,
  detailLevel,
  loadDetailPreference,
  loadSummaries,
  MAX_DETAIL,
  saveDetailPreference,
  saveSummary,
  summarizeSection,
  summaryKey,
  type SectionSummary,
  type StoredSummary,
  type SummaryBlock,
} from '../ai/summary';
import type { ImageRef, Section } from '../core/model';
import { sectionLabel } from '../core/model';
import { normalizeLatex } from '../core/zymarkup';
import { h, typeset } from './dom';
import { downloadFile, escapeHtml, katexCss, printPdf } from './exportDoc';
import { sanitizeHtml } from './sanitize';
import { toBase64 } from '../ai/studyGuide';
import { getAsset } from '../core/assets';

const errorMessage = (e: unknown) => (e instanceof Error ? e.message : String(e));

let cssInjected = false;
function injectCss() {
  if (cssInjected) return;
  cssInjected = true;
  document.head.append(h('style', {}, docCss));
}

/** AI text: inline math as \( \) and a few HTML tags, sanitized. */
function rich(text: string, tag = 'p', cls = ''): HTMLElement {
  const el = h(tag, cls ? { class: cls } : {});
  el.append(sanitizeHtml(normalizeLatex(text)));
  return el;
}

function list(items: string[], cls = ''): HTMLElement {
  return h('ul', cls ? { class: cls } : {}, ...items.map((i) => rich(i, 'li')));
}

function equation(latex: string): HTMLElement {
  const el = h('div');
  katex.render(normalizeLatex(latex), el, { displayMode: true, throwOnError: false, strict: false, trust: false });
  return el;
}

function blockEl(b: SummaryBlock, image: (id: string) => ImageRef | null): HTMLElement {
  switch (b.kind) {
    case 'heading':
      return rich(b.title || b.text, 'h3');
    case 'definition': {
      const el = h('div', { class: 'sm-def' });
      const p = h('p', {}, rich(`${b.title}${b.text ? ':' : ''}`, 'span', 'sm-def__term'), ' ');
      if (b.text) p.append(...rich(b.text, 'span').childNodes);
      el.append(p);
      if (b.latex) el.append(equation(b.latex));
      if (b.conditions.length) el.append(list(b.conditions, 'sm-cond'));
      return el;
    }
    case 'equation': {
      const el = h('div', { class: 'sm-eq' });
      if (b.title) el.append(rich(b.title, 'div', 'sm-eq__name'));
      if (b.latex) el.append(equation(b.latex));
      if (b.text) el.append(rich(b.text));
      if (b.items.length) el.append(h('div', { class: 'sm-label' }, 'Where'), list(b.items));
      if (b.conditions.length) el.append(h('div', { class: 'sm-label' }, 'Assumptions and conditions'), list(b.conditions, 'sm-cond'));
      return el;
    }
    case 'note':
      return h('div', { class: 'sm-note' }, rich(b.title || 'Note', 'div', 'sm-note__title'), b.text ? rich(b.text) : null, b.items.length ? list(b.items) : null);
    case 'list':
      return h('div', {}, b.title ? rich(b.title) : null, list(b.items), b.text ? rich(b.text) : null);
    case 'table': {
      const [head, ...body] = b.rows;
      const table = h(
        'table',
        {},
        head ? h('thead', {}, h('tr', {}, ...head.map((c) => rich(c, 'th')))) : null,
        h('tbody', {}, ...body.map((r) => h('tr', {}, ...r.map((c) => rich(c, 'td'))))),
      );
      return h('div', { class: 'sm-table' }, b.title ? rich(b.title, 'div', 'sm-table__title') : null, table, b.text ? rich(b.text) : null);
    }
    case 'figure': {
      const img = b.figure_id ? image(b.figure_id) : null;
      return h(
        'figure',
        { class: `sm-fig${img?.url ? ' sm-fig--image' : ''}` },
        img?.url ? h('img', { src: img.url, alt: img.alt || b.title, loading: 'lazy' }) : null,
        h('figcaption', {}, rich(b.title || 'Figure', 'div', 'sm-fig__title'), b.text ? rich(b.text) : null, b.items.length ? list(b.items) : null),
      );
    }
    case 'example':
      return h(
        'div',
        { class: 'sm-ex' },
        rich(b.title || 'Example', 'div', 'sm-ex__title'),
        b.text ? rich(b.text) : null,
        b.latex ? equation(b.latex) : null,
        b.items.length ? h('ol', {}, ...b.items.map((i) => rich(i, 'li'))) : null,
        b.conditions.length ? list(b.conditions, 'sm-cond') : null,
      );
    case 'paragraph':
    default:
      return h('div', {}, b.title ? rich(b.title, 'h3') : null, b.text ? rich(b.text) : null, b.items.length ? list(b.items) : null);
  }
}

const anchorId = (label: string) => `sm-${label.replace(/\./g, '-')}`;

function summaryBody(s: SectionSummary, image: (id: string) => ImageRef | null): HTMLElement[] {
  const out: HTMLElement[] = [];
  if (s.overview) out.push(rich(s.overview, 'p', 'sm-overview'));
  out.push(...s.blocks.map((b) => blockEl(b, image)));
  if (s.key_points.length) out.push(h('div', { class: 'sm-keys' }, h('div', { class: 'sm-keys__title' }, 'Key points'), list(s.key_points)));
  return out;
}

const fileBase = (title: string) =>
  title
    .replace(/[^\w\- .]+/g, '')
    .trim()
    .replace(/\s+/g, '-')
    .slice(0, 60) || 'summary';

/** Embeds images as data URIs so the downloaded file works offline (an image that can't be fetched keeps its link). */
async function inlineImages(root: HTMLElement) {
  await Promise.all(
    [...root.querySelectorAll('img')].map(async (img) => {
      img.removeAttribute('loading');
      try {
        // Images stored with the unit may not have been displayed yet (no src): read them directly.
        const blob = img.dataset.asset ? await getAsset(img.dataset.asset) : await fetch(img.src).then((r) => (r.ok ? r.blob() : null));
        if (!blob) return;
        const type = blob.type.startsWith('image/') ? blob.type : 'image/png';
        img.src = `data:${type};base64,${toBase64(new Uint8Array(await blob.arrayBuffer()))}`;
      } catch {
        /* keep the original URL */
      }
    }),
  );
}

/** Rough reading time of a rendered summary, in minutes (technical text: about 180 words a minute). */
function readingMinutes(el: HTMLElement): number {
  const words = (el.innerText || el.textContent || '').split(/\s+/).filter(Boolean).length;
  return Math.max(1, Math.round(words / 180));
}

type SlotState = 'missing' | 'waiting' | 'working' | 'error';

/** Renders the summaries of `sections` at the chosen detail level, generating the ones that aren't saved yet. */
export async function runSummaries(panel: HTMLElement, sections: Section[]) {
  injectCss();
  const labels = sections.map(sectionLabel);
  const title = `Study notes: ${labels.join(', ')}`;
  let detail = await loadDetailPreference();

  const steps = h('ol', { class: 'zy-gen__steps' });
  const status = h('div');
  const cancelBtn = h('button', { type: 'button', class: 'secondary' }, 'Cancel') as HTMLButtonElement;
  const pdfBtn = h('button', { type: 'button' }, 'Download PDF') as HTMLButtonElement;
  const htmlBtn = h('button', { type: 'button', class: 'secondary' }, 'Download HTML') as HTMLButtonElement;
  const missingBtn = h('button', { type: 'button' }, 'Summarize') as HTMLButtonElement;
  const regenAllBtn = h('button', { type: 'button', class: 'secondary' }, 'Regenerate all') as HTMLButtonElement;
  const toolbar = h('div', { class: 'cs-toolbar' }, missingBtn, pdfBtn, htmlBtn, regenAllBtn);

  const slider = h('input', { type: 'range', min: '1', max: String(MAX_DETAIL), step: '1', 'aria-label': 'Summary detail' }) as HTMLInputElement;
  slider.value = String(detail);
  const levelName = h('strong');
  const levelHint = h('span', { class: 'zy-muted' });
  const showLevelText = (n: number) => {
    const l = detailLevel(n);
    levelName.textContent = `${l.name} (${l.level} of ${MAX_DETAIL})`;
    levelHint.textContent = l.hint;
    slider.setAttribute('aria-valuetext', l.name);
  };
  showLevelText(detail);
  const ticks = h('div', { class: 'sm-ticks', 'aria-hidden': 'true' }, ...DETAIL_LEVELS.map((l) => h('span', {}, l.name)));
  const detailControl = h('div', { class: 'sm-detail' }, h('div', {}, 'Detail: ', levelName), slider, ticks, levelHint);

  const doc = h('article', { class: 'sm-doc' });
  const docSub = h('p', { class: 'sm-sub' });
  const toc = h('ol');
  doc.append(h('h1', {}, title), docSub, labels.length > 1 ? h('nav', { class: 'sm-toc' }, h('strong', {}, 'Contents'), toc) : '');
  const slots = new Map<string, HTMLElement>();
  for (const s of sections) {
    const label = sectionLabel(s);
    const slot = h('section', { class: 'sm-section', id: anchorId(label) });
    slots.set(label, slot);
    doc.append(slot);
    const link = h('a', { href: `#${anchorId(label)}` }, `${label} ${s.title}`);
    link.addEventListener('click', (e) => {
      e.preventDefault();
      slot.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    toc.append(h('li', {}, link));
  }

  panel.replaceChildren(
    h(
      'section',
      { class: 'zy-gen cs-panel' },
      h('h3', {}, `Summaries: ${labels.join(', ')}`),
      h('p', { class: 'hint' }, 'Study notes for each item, with its figures where they help. Written by the AI model chosen in AI settings and saved per detail level, so switching back to a level you already made is instant. Download PDF opens the print dialog: choose “Save as PDF”.'),
      detailControl,
      steps,
      status,
      toolbar,
    ),
    h('div', { class: 'sm-wrap' }, doc),
  );

  const saved = async (section: Section, level = detail): Promise<StoredSummary | null> =>
    (await loadSummaries(section.space))[summaryKey(sectionLabel(section), level)] ?? null;

  const fill = (section: Section, stored: StoredSummary | null, state: SlotState = 'missing', error = '') => {
    const label = sectionLabel(section);
    const slot = slots.get(label)!;
    const heading = h('h2', {}, h('span', { class: 'sm-num' }, label), stored?.summary.title ?? section.title);
    if (!stored) {
      const text = {
        missing: `Not summarized at ${detailLevel(detail).name} detail yet.`,
        waiting: 'Waiting…',
        working: 'Summarizing…',
        error: `Couldn’t summarize this section: ${error}`,
      }[state];
      slot.replaceChildren(heading, h('p', { class: state === 'error' ? 'sm-error' : 'sm-pending' }, text));
      return;
    }
    const redo = h('button', { type: 'button' }, 'Regenerate') as HTMLButtonElement;
    redo.addEventListener('click', () => void generate([section]));
    const readTime = h('span');
    const meta = h('div', { class: 'sm-meta' }, `${detailLevel(stored.detail ?? MAX_DETAIL).name} · ${new Date(stored.createdAt).toLocaleDateString()} · ${stored.model} · `, readTime, redo);
    const body = h('div', {}, ...summaryBody(stored.summary, (id) => findImage(id, [section])));
    slot.replaceChildren(heading, meta, body);
    typeset(slot);
    readTime.textContent = `about ${readingMinutes(body)} min read`;
  };

  /** Sections without a saved summary at the current level. */
  let missing: Section[] = [];
  const updateMissing = () => {
    missingBtn.hidden = running || missing.length === 0;
    missingBtn.textContent = `Summarize ${missing.length} section${missing.length === 1 ? '' : 's'} at ${detailLevel(detail).name} detail`;
  };

  /** Shows what's saved at the current level. */
  const showLevel = async () => {
    docSub.textContent = `${detailLevel(detail).name} study notes from your class material.`;
    missing = [];
    for (const s of sections) {
      const stored = await saved(s);
      fill(s, stored);
      if (!stored) missing.push(s);
    }
    updateMissing();
  };

  let running = false;
  let controller: AbortController | null = null;
  cancelBtn.addEventListener('click', () => controller?.abort());

  const generate = async (todo: Section[]) => {
    if (running || !todo.length) return;
    const settings = await loadSettings();
    let provider;
    try {
      provider = createProvider(settings);
    } catch (e) {
      status.replaceChildren(h('p', { class: 'status', 'data-tone': 'error' }, `${errorMessage(e)} (AI settings are at the bottom of the sidebar.)`));
      return;
    }
    const level = detail;
    running = true;
    controller = new AbortController();
    slider.disabled = true;
    for (const b of [pdfBtn, htmlBtn, regenAllBtn]) b.disabled = true;
    updateMissing();
    toolbar.append(cancelBtn);
    steps.replaceChildren();
    status.replaceChildren();
    const step = (text: string) => {
      for (const li of steps.querySelectorAll('li[data-active]')) li.removeAttribute('data-active');
      steps.append(h('li', { 'data-active': 'true' }, text));
    };
    if (settings.provider === 'claude-code') step('Using Claude Code through the Pluset helper. Each section can take a few minutes.');
    if (settings.parallel > 1 && todo.length > 1) step(`Writing up to ${Math.min(settings.parallel, todo.length)} sections at a time.`);
    for (const section of todo) if (todo.length > 1) fill(section, null, 'waiting');

    let done = 0;
    let failed = 0;
    let tokensIn = 0;
    let tokensOut = 0;
    let cost: number | null = 0;
    const signal = controller.signal;
    await mapLimited(todo, settings.parallel, async (section) => {
      if (signal.aborted) return;
      fill(section, null, 'working');
      try {
        const res = await summarizeSection({ section, detail: level, settings, provider, onProgress: step, signal });
        await saveSummary(res.stored);
        fill(section, res.stored);
        done++;
        tokensIn += res.usage.inputTokens + res.usage.cacheReadTokens + res.usage.cacheWriteTokens;
        tokensOut += res.usage.outputTokens;
        cost = cost === null || res.cost === null ? null : cost + res.cost;
      } catch (e) {
        const previous = await saved(section, level);
        if (e instanceof AiError && e.kind === 'cancelled') {
          fill(section, previous);
          return;
        }
        failed++;
        if (previous) fill(section, previous);
        else fill(section, null, 'error', errorMessage(e));
        step(`${sectionLabel(section)} failed: ${errorMessage(e)}`);
      }
    });
    const cancelled = signal.aborted;
    for (const li of steps.querySelectorAll('li[data-active]')) li.removeAttribute('data-active');
    const usage = settings.provider === 'claude-code' ? 'counted toward your Claude plan’s usage' : cost === null ? '' : `about $${cost.toFixed(2)}`;
    status.replaceChildren(
      h(
        'p',
        { class: 'status', 'data-tone': failed || cancelled ? 'error' : 'ok' },
        `${cancelled ? 'Cancelled. ' : ''}Summarized ${done} section${done === 1 ? '' : 's'}${failed ? `, ${failed} failed (click Regenerate on it to retry)` : ''}.`,
      ),
      done ? h('p', { class: 'zy-muted' }, `${modelInfo(settings, settings.generatorModel)?.label ?? settings.generatorModel} · ${Math.round(tokensIn / 1000)}k tokens in, ${Math.round(tokensOut / 1000)}k out${usage ? ` · ${usage}` : ''}`) : '',
    );
    cancelBtn.remove();
    for (const b of [pdfBtn, htmlBtn, regenAllBtn]) b.disabled = false;
    slider.disabled = false;
    running = false;
    await showLevel(); // restores sections that were cancelled or still waiting
  };

  slider.addEventListener('input', () => showLevelText(Number(slider.value)));
  slider.addEventListener('change', async () => {
    detail = detailLevel(Number(slider.value)).level;
    showLevelText(detail);
    steps.replaceChildren();
    status.replaceChildren();
    await saveDetailPreference(detail);
    await showLevel();
  });
  missingBtn.addEventListener('click', () => void generate(missing));
  regenAllBtn.addEventListener('click', () => void generate(sections));

  const exportHtml = async () => {
    const clone = doc.cloneNode(true) as HTMLElement;
    clone.querySelectorAll('.sm-meta, .sm-pending, .sm-error').forEach((el) => el.remove());
    await inlineImages(clone);
    return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
${await katexCss()}
${docCss}
@page { size: letter; margin: 0.5in 0; }
html, body { margin: 0; background: #fff; }
@media screen { body { background: #8a8a8a; padding: 18px 0; } .sm-doc { box-shadow: 0 2px 10px rgba(0,0,0,.35); } }
@media print { .sm-doc { max-width: none; padding-top: 0; padding-bottom: 0; } }
</style></head>
<body>${clone.outerHTML}</body></html>`;
  };
  const busy = async (btn: HTMLButtonElement, fn: () => Promise<void>) => {
    btn.disabled = true;
    try {
      await fn();
    } catch (e) {
      status.replaceChildren(h('p', { class: 'status', 'data-tone': 'error' }, `Download failed: ${errorMessage(e)}`));
    } finally {
      btn.disabled = false;
    }
  };
  const fileName = () => `${fileBase(`${title} ${detailLevel(detail).name}`)}.html`;
  htmlBtn.addEventListener('click', () => void busy(htmlBtn, async () => downloadFile(fileName(), new Blob([await exportHtml()], { type: 'text/html' }))));
  pdfBtn.addEventListener('click', () => void busy(pdfBtn, async () => printPdf(await exportHtml())));

  // Show what's saved at the remembered level, then write the rest.
  await showLevel();
  await generate(missing);
}
