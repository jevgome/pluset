// Shows study-note summaries of the ticked sections as one document, generating
// (one request per section, in order) any that aren't saved yet. The document can
// be downloaded as a PDF (print dialog) or a self-contained HTML file.

import katex from 'katex';
import docCss from './summary.css?inline';
import { AiError } from '../ai/provider';
import { mapLimited } from '../ai/parallel';
import { createProvider, loadSettings, modelInfo } from '../ai/settings';
import { loadSummaries, saveSummary, summarizeSection, type SectionSummary, type StoredSummary, type SummaryBlock } from '../ai/summary';
import type { Section } from '../core/model';
import { sectionLabel } from '../core/model';
import { normalizeLatex } from '../core/zymarkup';
import { h, typeset } from './dom';
import { downloadFile, escapeHtml, katexCss, printPdf } from './exportDoc';
import { sanitizeHtml } from './sanitize';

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

function blockEl(b: SummaryBlock): HTMLElement {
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
    case 'figure':
      return h('div', { class: 'sm-fig' }, rich(b.title || 'Figure', 'div', 'sm-fig__title'), b.text ? rich(b.text) : null, b.items.length ? list(b.items) : null);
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

function summaryBody(s: SectionSummary): HTMLElement[] {
  const out: HTMLElement[] = [];
  if (s.overview) out.push(rich(s.overview, 'p', 'sm-overview'));
  out.push(...s.blocks.map(blockEl));
  if (s.key_points.length) out.push(h('div', { class: 'sm-keys' }, h('div', { class: 'sm-keys__title' }, 'Key points'), list(s.key_points)));
  return out;
}

const fileBase = (title: string) =>
  title
    .replace(/[^\w\- .]+/g, '')
    .trim()
    .replace(/\s+/g, '-')
    .slice(0, 60) || 'summary';

/** Renders the summaries of `sections`, generating the ones that aren't saved yet. */
export async function runSummaries(panel: HTMLElement, sections: Section[]) {
  injectCss();
  const labels = sections.map(sectionLabel);
  const title = `Study notes: ${labels.join(', ')}`;

  const steps = h('ol', { class: 'zy-gen__steps' });
  const status = h('div');
  const cancelBtn = h('button', { type: 'button', class: 'secondary' }, 'Cancel') as HTMLButtonElement;
  const pdfBtn = h('button', { type: 'button' }, 'Download PDF') as HTMLButtonElement;
  const htmlBtn = h('button', { type: 'button', class: 'secondary' }, 'Download HTML') as HTMLButtonElement;
  const regenAllBtn = h('button', { type: 'button', class: 'secondary' }, 'Regenerate all') as HTMLButtonElement;
  const toolbar = h('div', { class: 'cs-toolbar' }, pdfBtn, htmlBtn, regenAllBtn);

  const doc = h('article', { class: 'sm-doc' });
  const toc = h('ol');
  doc.append(
    h('h1', {}, title),
    h('p', { class: 'sm-sub' }, 'Study notes from your zyBooks sections. Figures are described in words.'),
    labels.length > 1 ? h('nav', { class: 'sm-toc' }, h('strong', {}, 'Contents'), toc) : '',
  );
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
      h('p', { class: 'hint' }, 'Complete study notes for each section: every definition, equation, assumption and note, with figures explained in words. Written by the AI model chosen in AI settings, one section at a time, and saved so they open instantly next time. Download PDF opens the print dialog: choose “Save as PDF”.'),
      steps,
      status,
      toolbar,
    ),
    h('div', { class: 'sm-wrap' }, doc),
  );

  const fill = (section: Section, stored: StoredSummary | null, state: 'pending' | 'working' | 'error' = 'pending', error = '') => {
    const label = sectionLabel(section);
    const slot = slots.get(label)!;
    const heading = h('h2', {}, h('span', { class: 'sm-num' }, label), stored?.summary.title ?? section.title);
    if (!stored) {
      const text = state === 'working' ? 'Summarizing…' : state === 'error' ? `Couldn’t summarize this section: ${error}` : 'Waiting…';
      slot.replaceChildren(heading, h('p', { class: state === 'error' ? 'sm-error' : 'sm-pending' }, text));
      return;
    }
    const redo = h('button', { type: 'button' }, 'Regenerate') as HTMLButtonElement;
    redo.addEventListener('click', () => void generate([section]));
    const meta = h('div', { class: 'sm-meta' }, `${new Date(stored.createdAt).toLocaleDateString()} · ${stored.model}`, redo);
    slot.replaceChildren(heading, meta, ...summaryBody(stored.summary));
    typeset(slot);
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
    running = true;
    controller = new AbortController();
    for (const b of [pdfBtn, htmlBtn, regenAllBtn]) b.disabled = true;
    toolbar.append(cancelBtn);
    steps.replaceChildren();
    status.replaceChildren();
    const step = (text: string) => {
      for (const li of steps.querySelectorAll('li[data-active]')) li.removeAttribute('data-active');
      steps.append(h('li', { 'data-active': 'true' }, text));
    };
    if (settings.provider === 'claude-code') step('Using Claude Code through the Pluset helper. Each section can take a few minutes.');
    if (settings.parallel > 1 && todo.length > 1) step(`Writing up to ${Math.min(settings.parallel, todo.length)} sections at a time.`);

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
        const res = await summarizeSection({ section, settings, provider, onProgress: step, signal });
        await saveSummary(res.stored);
        fill(section, res.stored);
        done++;
        tokensIn += res.usage.inputTokens + res.usage.cacheReadTokens + res.usage.cacheWriteTokens;
        tokensOut += res.usage.outputTokens;
        cost = cost === null || res.cost === null ? null : cost + res.cost;
      } catch (e) {
        const saved = (await loadSummaries(section.book))[sectionLabel(section)] ?? null;
        if (e instanceof AiError && e.kind === 'cancelled') {
          fill(section, saved);
          return;
        }
        failed++;
        if (saved) fill(section, saved);
        else fill(section, null, 'error', errorMessage(e));
        step(`${sectionLabel(section)} failed: ${errorMessage(e)}`);
      }
    });
    const cancelled = controller.signal.aborted;
    // Sections still waiting after a cancel go back to their saved version, if any.
    if (cancelled) {
      for (const section of todo) {
        const slot = slots.get(sectionLabel(section))!;
        if (slot.querySelector('.sm-pending')) fill(section, (await loadSummaries(section.book))[sectionLabel(section)] ?? null);
      }
    }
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
    running = false;
  };

  regenAllBtn.addEventListener('click', () => void generate(sections));

  const exportHtml = async () => {
    const clone = doc.cloneNode(true) as HTMLElement;
    clone.querySelectorAll('.sm-meta, .sm-pending, .sm-error').forEach((el) => el.remove());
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
  htmlBtn.addEventListener('click', () => void busy(htmlBtn, async () => downloadFile(`${fileBase(title)}.html`, new Blob([await exportHtml()], { type: 'text/html' }))));
  pdfBtn.addEventListener('click', () => void busy(pdfBtn, async () => printPdf(await exportHtml())));

  // Show what's saved, then generate the rest.
  const missing: Section[] = [];
  const savedByBook = new Map<string, Record<string, StoredSummary>>();
  for (const s of sections) {
    if (!savedByBook.has(s.book)) savedByBook.set(s.book, await loadSummaries(s.book));
    const saved = savedByBook.get(s.book)![sectionLabel(s)] ?? null;
    fill(s, saved);
    if (!saved) missing.push(s);
  }
  await generate(missing);
}
