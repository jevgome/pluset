// The cheat sheet maker: pick a study guide and/or sections, have the selected AI
// model write the sheet, then lay it out on at most the chosen number of printed pages (two
// unless changed; shrinking the font as far as stays readable) and download it as a PDF or a
// standalone HTML file, with or without what still runs past the limit.

import katex from 'katex';
import sheetCss from './cheatSheet.css?inline';
import {
  deleteCheatSheet,
  generateCheatSheet,
  DEFAULT_PAGES,
  keepSheetFiles,
  listCheatSheets,
  PAGE_CHOICES,
  readsFiles,
  saveCheatSheet,
  sheetFiles,
  sheetPages,
  type CheatItem,
  type CheatSheetResult,
  type Paper,
  type StoredCheatSheet,
} from '../ai/cheatSheet';
import { AiError, type AiProvider } from '../ai/provider';
import { createProvider, loadSettings, modelInfo, type AiSettings } from '../ai/settings';
import { readStudyGuide, STUDY_GUIDE_ACCEPT, type StudyGuide } from '../ai/studyGuide';
import type { Section } from '../core/model';
import { sectionLabel } from '../core/model';
import { loadUnit } from '../core/storage';
import { h, typeset } from './dom';
import { downloadFile, escapeHtml, katexCss, printPdf } from './exportDoc';

/** Font sizes tried when fitting, in points. Below 6 pt gets hard to read. */
const MAX_PT = 10;
const MIN_PT = 6;

const errorMessage = (e: unknown) => (e instanceof Error ? e.message : String(e));

let cssInjected = false;
function injectCss() {
  if (cssInjected) return;
  cssInjected = true;
  document.head.append(h('style', {}, sheetCss));
}

export interface CheatSheetPanel {
  /** Call when the library selection changes. */
  refreshSections(): void;
}

/** What the assistant fills in before making a sheet (and whether to start right away). */
export interface CheatSheetPreset {
  /** A saved sheet's id, to open it right away. */
  open?: string;
  instructions?: string;
  pages?: number;
  start?: boolean;
}

export function mountCheatSheet(panel: HTMLElement, space: string, getSections: () => Promise<Section[]>, preset?: CheatSheetPreset): CheatSheetPanel {
  injectCss();
  let guide: StudyGuide | null = null;
  let guideFile: File | null = null;

  const fileInput = h('input', { type: 'file', accept: STUDY_GUIDE_ACCEPT }) as HTMLInputElement;
  const fileStatus = h('span', { class: 'zy-muted' });
  const sectionsNote = h('p', { class: 'hint' });
  const focusInput = h('input', { type: 'text', placeholder: 'Optional, e.g. "Exam 2 topics only" or "every equation this practice exam needs, plus other key ones from the notes"', spellcheck: 'false' }) as HTMLInputElement;
  const paperSelect = h('select', {}, h('option', { value: 'letter' }, 'Letter'), h('option', { value: 'a4' }, 'A4')) as HTMLSelectElement;
  const colsSelect = h('select', {}, ...[3, 4, 5].map((n) => h('option', { value: String(n), ...(n === 4 ? { selected: '' } : {}) }, `${n} columns`))) as HTMLSelectElement;
  const pagesSelect = pagesPicker(DEFAULT_PAGES);
  const makeBtn = h('button', { type: 'button' }, 'Make cheat sheet') as HTMLButtonElement;
  const modelNote = h('p', { class: 'hint' });
  const steps = h('ol', { class: 'zy-gen__steps' });
  const status = h('div');
  const savedList = h('ul', { class: 'cs-saved' });
  const saved = h('details', { class: 'cs-saved-wrap' }, h('summary', {}, 'Saved cheat sheets'), savedList);
  const output = h('div', { class: 'cs-output' });

  panel.replaceChildren(
    h(
      'section',
      { class: 'zy-gen cs-panel' },
      h('h3', {}, 'Cheat sheet'),
      h('p', { class: 'hint' }, 'Up to two pages (or as many as you choose), mostly equations with the assumptions and special cases for using them, plus key definitions and concepts. Written by the AI model chosen in AI settings, only from your study guide and the items you tick in the library, pictures included (handwritten notes, slides, figures) when the model reads images.'),
      h('label', { class: 'field' }, h('span', {}, 'Study guide (PDF, Word, text or image)'), h('span', { class: 'cs-file' }, fileInput, fileStatus)),
      h('div', { class: 'field' }, h('span', {}, 'Class material'), sectionsNote),
      h('label', { class: 'field' }, h('span', {}, 'Instructions'), focusInput),
      h('div', { class: 'cs-options' }, h('label', { class: 'field' }, h('span', {}, 'Paper'), paperSelect), h('label', { class: 'field' }, h('span', {}, 'Layout'), colsSelect), h('label', { class: 'field' }, h('span', {}, 'Max pages'), pagesSelect)),
      h('div', { class: 'cs-actions' }, makeBtn),
      modelNote,
      steps,
      status,
      saved,
    ),
    output,
  );

  /** Told when the library's ticks change (the open sheet's revise form lists them). */
  let ticksChanged = () => {};
  const refreshSections = async () => {
    const labels = (await getSections()).map(sectionLabel);
    sectionsNote.textContent = labels.length
      ? `${labels.join(', ')} (ticked in the library)`
      : 'None ticked. Tick items in the library to give the AI their equations and conditions.';
    ticksChanged();
  };

  const refreshModel = async () => {
    const s = await loadSettings();
    const label = modelInfo(s, s.generatorModel)?.label ?? s.generatorModel;
    modelNote.textContent = `Model: ${label}${readsFiles(s) ? ' (reads PDFs and images directly)' : ' (reads the file’s text)'}. Change it in AI settings.`;
  };

  /** Shows a sheet with its revise form, after `note` (what just happened). */
  const open = (s: StoredCheatSheet, note: Node[] = []) => showSheet(output, s, [...note, reviseForm(s)]);

  const refreshSaved = async () => {
    const list = await listCheatSheets(space);
    saved.hidden = list.length === 0;
    savedList.replaceChildren(
      ...list.map((s) => {
        const revised = s.revisions?.length ? ` · revised${s.revisions.length > 1 ? ` ×${s.revisions.length}` : ''}` : '';
        const btn = h('button', { type: 'button', class: 'library__open' }, s.sheet.title, h('span', { class: 'zy-muted' }, ` · ${new Date(s.createdAt).toLocaleDateString()}${s.sections.length ? ` · ${s.sections.join(', ')}` : ''}${revised}`));
        btn.addEventListener('click', () => void open(s));
        const del = h('button', { type: 'button', class: 'library__delete', title: 'Delete', 'aria-label': `Delete ${s.sheet.title}` }, '×');
        del.addEventListener('click', async () => {
          await deleteCheatSheet(s);
          if (output.dataset.sheet === s.id) output.replaceChildren();
          await refreshSaved();
        });
        return h('li', {}, btn, del);
      }),
    );
  };

  fileInput.addEventListener('change', async () => {
    guide = null;
    guideFile = null;
    const file = fileInput.files?.[0];
    if (!file) {
      fileStatus.textContent = '';
      return;
    }
    fileStatus.textContent = 'Reading…';
    try {
      guide = await readStudyGuide(file);
      guideFile = file;
      const words = guide.text.split(/\s+/).filter(Boolean).length;
      fileStatus.textContent = [guide.pages && `${guide.pages} page${guide.pages === 1 ? '' : 's'}`, words ? `${words.toLocaleString()} words of text` : guide.image ? 'image' : 'no text found'].filter(Boolean).join(', ');
    } catch (e) {
      fileInput.value = '';
      fileStatus.textContent = errorMessage(e);
    }
  });

  /**
   * Runs one AI request: its progress in `stepsEl`, a Cancel button after `btn` while it runs,
   * and what went wrong in `statusEl`. `work` makes, saves and shows the sheet.
   */
  async function runAi(btn: HTMLButtonElement, stepsEl: HTMLElement, statusEl: HTMLElement, failed: string, work: (run: AiRun) => Promise<void>) {
    const step = (text: string) => {
      for (const li of stepsEl.querySelectorAll('li[data-active]')) li.removeAttribute('data-active');
      stepsEl.append(h('li', { 'data-active': 'true' }, text));
    };
    const settle = () => {
      for (const li of stepsEl.querySelectorAll('li[data-active]')) li.removeAttribute('data-active');
    };
    stepsEl.replaceChildren();
    statusEl.replaceChildren();
    const settings = await loadSettings();
    let provider;
    try {
      provider = createProvider(settings);
    } catch (e) {
      statusEl.replaceChildren(h('p', { class: 'status', 'data-tone': 'error' }, `${errorMessage(e)} (AI settings are at the bottom of the sidebar.)`));
      return;
    }
    const controller = new AbortController();
    const cancel = h('button', { type: 'button', class: 'secondary' }, 'Cancel') as HTMLButtonElement;
    cancel.addEventListener('click', () => controller.abort());
    btn.disabled = true;
    btn.after(cancel);
    if (settings.provider === 'claude-code') step('Using Claude Code through the Pluset helper. This can take a few minutes.');
    try {
      await work({ settings, provider, step, signal: controller.signal });
      settle();
    } catch (e) {
      settle();
      const msg = e instanceof AiError && e.kind === 'cancelled' ? 'Cancelled.' : `${failed}: ${errorMessage(e)}`;
      statusEl.replaceChildren(h('p', { class: 'status', 'data-tone': 'error' }, msg));
    } finally {
      cancel.remove();
      btn.disabled = false;
    }
  }

  /** Keeps the files with a new sheet. The sheet is saved even if they can't be (it just can't send them when revised). */
  const keepFiles = async (id: string, files: File[]) => {
    try {
      return files.length ? await keepSheetFiles(space, id, files) : [];
    } catch (e) {
      console.warn('Pluset: couldn’t keep the cheat sheet’s files:', e);
      return [];
    }
  };

  makeBtn.addEventListener('click', async () => {
    const sections = await getSections();
    await refreshSections();
    if (!guide && sections.length === 0) {
      steps.replaceChildren();
      status.replaceChildren(h('p', { class: 'status', 'data-tone': 'error' }, 'Choose a study guide file or tick some sections in the library first.'));
      return;
    }
    await runAi(makeBtn, steps, status, 'Couldn’t make the cheat sheet', async ({ settings, provider, step, signal }) => {
      const columns = Number(colsSelect.value);
      const maxPages = Number(pagesSelect.value);
      const res = await generateCheatSheet({ guide, sections, focus: focusInput.value, columns, pages: maxPages, settings, provider, onProgress: step, signal });
      const id = crypto.randomUUID();
      const stored: StoredCheatSheet = {
        id,
        space,
        createdAt: new Date().toISOString(),
        model: res.model,
        guideName: guide?.name ?? null,
        sections: sections.map(sectionLabel),
        focus: focusInput.value.trim(),
        paper: paperSelect.value as Paper,
        columns,
        maxPages,
        files: await keepFiles(id, guideFile ? [guideFile] : []),
        sheet: res.sheet,
      };
      await saveCheatSheet(stored);
      await refreshSaved();
      const n = res.sheet.groups.reduce((a, g) => a + g.items.length, 0);
      status.replaceChildren(
        h('p', { class: 'status', 'data-tone': 'ok' }, `✓ Made a cheat sheet with ${n} items. It’s saved; you can reopen it below.`),
        h('p', { class: 'zy-muted' }, usageLine(settings, res)),
      );
      await open(stored);
    });
  });

  /** Above a sheet: ask for a change, made from the sheet's own materials plus any added now. */
  function reviseForm(s: StoredCheatSheet): HTMLElement {
    const request = h('textarea', { rows: '3', placeholder: 'e.g. "Add the energy equation with head loss", "Drop the definitions and use the room for more equations", "Cover everything in the added practice exam"' }) as HTMLTextAreaElement;
    const kept = s.files ?? [];
    const guideKept = Boolean(s.guideName) && kept[0] === s.guideName;
    const uses = [s.sections.length && `section${s.sections.length > 1 ? 's' : ''} ${s.sections.join(', ')}`, ...kept].filter(Boolean).join(' · ');
    const lost = s.guideName && !guideKept ? ` Its study guide (${s.guideName}) wasn’t kept with it: add the file again below to use it.` : '';
    const usesNote = h('p', { class: 'hint' }, `Revised from what it was made from: ${uses || 'nothing that was kept'}.${lost}`);
    const tickBox = h('input', { type: 'checkbox' }) as HTMLInputElement;
    const tickNote = h('span', { class: 'zy-muted' });
    const tickLabel = h('label', { class: 'cs-check' }, tickBox, ' Also use the items ticked in the library ', tickNote);
    const filesInput = h('input', { type: 'file', accept: STUDY_GUIDE_ACCEPT, multiple: '' }) as HTMLInputElement;
    const btn = h('button', { type: 'button' }, 'Revise') as HTMLButtonElement;
    const revSteps = h('ol', { class: 'zy-gen__steps' });
    const revStatus = h('div');

    /** Ticked items the sheet doesn't use yet. */
    const newTicked = async () => (await getSections()).filter((x) => !s.sections.includes(sectionLabel(x)));
    const showTicked = async () => {
      const fresh = await newTicked();
      tickBox.disabled = fresh.length === 0;
      if (!fresh.length) tickBox.checked = false;
      tickNote.textContent = fresh.length ? `(${fresh.map(sectionLabel).join(', ')})` : '(none ticked that it doesn’t already use)';
    };
    ticksChanged = () => void showTicked();
    void showTicked();

    btn.addEventListener('click', async () => {
      const ask = request.value.trim();
      if (!ask) {
        revSteps.replaceChildren();
        revStatus.replaceChildren(h('p', { class: 'status', 'data-tone': 'error' }, 'Say what to change first.'));
        request.focus();
        return;
      }
      await runAi(btn, revSteps, revStatus, 'Couldn’t revise the cheat sheet', async ({ settings, provider, step, signal }) => {
        step('Gathering the sheet’s materials…');
        // What it was made from: its sections (those still in the library) and its kept files.
        const sections: Section[] = [];
        const gone: string[] = [];
        for (const label of s.sections) {
          const sec = await loadUnit(s.space, label).catch(() => null);
          if (sec) sections.push(sec);
          else gone.push(label);
        }
        const keptFiles = await sheetFiles(s);
        const keptGuide = guideKept && keptFiles[0]?.name === s.guideName ? keptFiles[0]! : null;
        const oldExtras = keptFiles.filter((f) => f !== keptGuide);
        // And what's added now.
        const added: string[] = [];
        if (tickBox.checked) {
          const fresh = await newTicked();
          sections.push(...fresh);
          if (fresh.length) added.push(`section${fresh.length > 1 ? 's' : ''} ${fresh.map(sectionLabel).join(', ')}`);
        }
        const newFiles = [...(filesInput.files ?? [])];
        for (const f of newFiles) added.push(`the file "${f.name}"`);
        const read = async (f: File) => {
          try {
            return await readStudyGuide(f);
          } catch (e) {
            throw new AiError('other', `${f.name}: ${errorMessage(e)}`);
          }
        };
        const guideRead = keptGuide ? await read(keptGuide) : null;
        const extra = await Promise.all([...oldExtras, ...newFiles].map(read));
        if (gone.length) step(`No longer in the library, so left out: ${gone.join(', ')}`);

        const res = await generateCheatSheet({
          guide: guideRead,
          extra,
          sections,
          focus: s.focus,
          columns: s.columns,
          pages: sheetPages(s),
          revise: { sheet: s.sheet, request: ask, added },
          settings,
          provider,
          onProgress: step,
          signal,
        });
        const id = crypto.randomUUID();
        const revised: StoredCheatSheet = {
          ...s,
          id,
          createdAt: new Date().toISOString(),
          model: res.model,
          sections: sections.map(sectionLabel),
          files: await keepFiles(id, [...keptFiles, ...newFiles]),
          revisions: [...(s.revisions ?? []), ask],
          sheet: res.sheet,
        };
        await saveCheatSheet(revised);
        await refreshSaved();
        const n = res.sheet.groups.reduce((a, g) => a + g.items.length, 0);
        await open(revised, [
          h('p', { class: 'status', 'data-tone': 'ok' }, `✓ Revised: ${n} items. Saved as a new cheat sheet; the one before is still under Saved cheat sheets.`),
          h('p', { class: 'zy-muted' }, usageLine(settings, res)),
        ]);
      });
    });

    return h(
      'details',
      { class: 'cs-revise' },
      h('summary', {}, 'Ask for a change'),
      h(
        'div',
        { class: 'cs-revise__body' },
        h('label', { class: 'field' }, h('span', {}, 'What to change'), request),
        usesNote,
        tickLabel,
        h('label', { class: 'field' }, h('span', {}, 'Add files (optional: PDF, Word, text or image)'), filesInput),
        h('div', { class: 'cs-actions' }, btn),
        revSteps,
        revStatus,
      ),
    );
  }

  if (preset?.instructions) focusInput.value = preset.instructions;
  if (preset?.pages && PAGE_CHOICES.includes(preset.pages)) pagesSelect.value = String(preset.pages);
  void refreshSections();
  void refreshModel();
  void refreshSaved();
  if (preset?.start) makeBtn.click();
  if (preset?.open) {
    const id = preset.open;
    void listCheatSheets(space).then((list) => {
      const s = list.find((x) => x.id === id);
      if (s) void open(s).then(() => output.scrollIntoView({ block: 'start' }));
    });
  }
  return { refreshSections: () => void refreshSections() };
}

interface AiRun {
  settings: AiSettings;
  provider: AiProvider;
  step: (text: string) => void;
  signal: AbortSignal;
}

/** The model, tokens and cost of a request, in one line. */
function usageLine(settings: AiSettings, res: CheatSheetResult): string {
  const u = res.usage;
  const cost = settings.provider === 'claude-code' ? ' · counted toward your Claude plan’s usage' : res.cost === null ? '' : ` · about $${res.cost.toFixed(2)}`;
  return `${modelInfo(settings, res.model)?.label ?? res.model} · ${Math.round((u.inputTokens + u.cacheReadTokens + u.cacheWriteTokens) / 1000)}k tokens in, ${Math.round(u.outputTokens / 1000)}k out${cost}`;
}

/** A select of page limits, `value` chosen. */
function pagesPicker(value: number): HTMLSelectElement {
  const select = h('select', {}, ...PAGE_CHOICES.map((n) => h('option', { value: String(n) }, `${n} page${n === 1 ? '' : 's'}`))) as HTMLSelectElement;
  select.value = String(value);
  return select;
}

/* ---------- Sheet view ---------- */

/** Typesets inline math, keeping punctuation right after a formula on the formula's line ("ρ:" not "ρ / :"). */
function typesetGlued(root: HTMLElement) {
  typeset(root);
  for (const katexEl of root.querySelectorAll<HTMLElement>('.katex')) {
    if (katexEl.closest('.cs-eq')) continue;
    // auto-render puts each formula in its own bare <span>.
    const parent = katexEl.parentElement;
    const k = parent && parent !== root && parent.tagName === 'SPAN' && !parent.className && parent.childNodes.length === 1 ? parent : katexEl;
    const next = k.nextSibling;
    const m = next?.nodeType === Node.TEXT_NODE ? /^[:;,.!?%)\]]+/.exec(next.textContent ?? '') : null;
    if (!next || !m) continue;
    const wrap = h('span', { class: 'cs-nobr' });
    k.replaceWith(wrap);
    wrap.append(k, m[0]);
    next.textContent = next.textContent!.slice(m[0].length);
  }
}

function itemEl(item: CheatItem, onRemove: (() => void) | null): HTMLElement {
  const el = h('div', { class: `cs-item cs-item--${item.kind}` });
  const name = h('span', { class: 'cs-name' }, item.name);
  const src = item.source ? h('span', { class: 'cs-src' }, item.source) : null;
  if (item.kind === 'equation') {
    el.append(h('div', {}, name, src));
    if (item.latex) el.append(eqEl(item.latex));
    if (item.text) el.append(h('div', { class: 'cs-text' }, item.text));
  } else {
    name.textContent = `${item.name}${item.text ? ': ' : ''}`;
    el.append(h('div', {}, name, item.text ? h('span', { class: 'cs-text' }, item.text) : null, src));
    if (item.latex) el.append(eqEl(item.latex));
  }
  if (item.conditions.length) el.append(h('ul', { class: 'cs-cond' }, ...item.conditions.map((c) => h('li', {}, c))));
  if (onRemove) {
    const rm = h('button', { type: 'button', class: 'cs-remove', title: 'Remove from the sheet', 'aria-label': `Remove ${item.name}` }, '×');
    rm.addEventListener('click', onRemove);
    el.append(rm);
  }
  typesetGlued(el);
  return el;
}

/** The unbreakable pieces that flow through the columns: group heading + first item, then each item. */
function sheetBlocks(s: StoredCheatSheet, onRemove: (g: number, i: number) => void): HTMLElement[] {
  const blocks: HTMLElement[] = [];
  s.sheet.groups.forEach((group, gi) => {
    group.items.forEach((item, ii) => {
      const block = h('div', { class: 'cs-block' });
      if (ii === 0 && group.heading) {
        const head = h('div', { class: 'cs-group' }, group.heading);
        typeset(head);
        block.append(head);
      }
      block.append(itemEl(item, () => onRemove(gi, ii)));
      blocks.push(block);
    });
  });
  return blocks;
}

function newPage(s: StoredCheatSheet, first: boolean): { page: HTMLElement; cols: HTMLElement } {
  const cols = h('div', { class: 'cs-cols' });
  cols.style.setProperty('--cs-cols', String(s.columns));
  const page = h('div', { class: `cs-page cs-page--${s.paper}` });
  if (first) {
    const meta = [s.sections.join(', '), s.guideName ?? ''].filter(Boolean).join(' · ');
    const head = h('div', { class: 'cs-head' }, h('span', { class: 'cs-title' }, s.sheet.title), h('span', { class: 'cs-meta' }, meta));
    typeset(head);
    page.append(head);
  }
  page.append(cols);
  return { page, cols };
}

/** Did `block` land outside the page's columns (in an overflow column to the right, or below)? */
function overflows(cols: HTMLElement, block: HTMLElement): boolean {
  const box = cols.getBoundingClientRect();
  return [...block.getClientRects()].some((r) => r.right > box.right + 1 || r.bottom > box.bottom + 1);
}

const renderEq = (el: HTMLElement, latex: string, wrap: boolean) =>
  // Inline mode lets KaTeX break the line at top-level = and + signs; \displaystyle keeps fractions full size.
  katex.render(wrap ? `\\displaystyle ${latex}` : latex, el, { displayMode: !wrap, throwOnError: false, strict: false, trust: false });

function eqEl(latex: string): HTMLElement {
  const eq = h('div', { class: 'cs-eq' });
  eq.dataset.latex = latex;
  renderEq(eq, latex, false);
  return eq;
}

/**
 * Makes display equations fit their column: one much wider than the column is
 * wrapped onto several lines; anything still too wide is scaled down.
 */
function fitEquations(root: HTMLElement) {
  const widthRatio = (eq: HTMLElement) => {
    const inner = eq.querySelector<HTMLElement>('.katex-display > .katex') ?? eq.querySelector<HTMLElement>('.katex');
    return inner ? eq.clientWidth / Math.max(1, inner.scrollWidth, ...[...inner.querySelectorAll<HTMLElement>('.katex-base, .base')].map((b) => b.offsetWidth)) : 1;
  };
  for (const eq of root.querySelectorAll<HTMLElement>('.cs-eq')) {
    const latex = eq.dataset.latex ?? '';
    eq.style.fontSize = '';
    eq.classList.remove('cs-eq--wrap');
    renderEq(eq, latex, false);
    let ratio = widthRatio(eq);
    if (ratio < 0.9) {
      eq.classList.add('cs-eq--wrap');
      renderEq(eq, latex, true);
      ratio = widthRatio(eq);
    }
    if (ratio < 1) eq.style.fontSize = `${Math.max(0.45, ratio * 0.98).toFixed(3)}em`;
  }
}

/** Flows `blocks` into pages at `pt` font size; returns the pages (may be more than the sheet's limit). */
function layout(container: HTMLElement, s: StoredCheatSheet, blocks: HTMLElement[], pt: number): HTMLElement[] {
  container.style.setProperty('--cs-font', `${pt}pt`);
  container.replaceChildren();
  let current = newPage(s, true);
  container.append(current.page);
  // Equation widths depend only on the column width and font size: measure them in place first.
  current.cols.append(...blocks);
  fitEquations(current.cols);
  current.cols.replaceChildren();

  const pages = [current.page];
  for (const block of blocks) {
    current.cols.append(block);
    if (current.cols.childElementCount > 1 && overflows(current.cols, block)) {
      block.remove();
      current = newPage(s, false);
      container.append(current.page);
      pages.push(current.page);
      current.cols.append(block);
    }
  }
  return pages;
}

/** Largest font size (0.25 pt steps) at which the sheet fits its page limit. */
function fit(container: HTMLElement, s: StoredCheatSheet, blocks: HTMLElement[]): { pt: number; pages: HTMLElement[] } {
  const limit = sheetPages(s);
  const steps = Math.round((MAX_PT - MIN_PT) / 0.25);
  const at = (k: number) => MIN_PT + k * 0.25;
  if (layout(container, s, blocks, at(steps)).length <= limit) return { pt: at(steps), pages: [...container.children] as HTMLElement[] };
  let lo = 0;
  let hi = steps;
  if (layout(container, s, blocks, at(lo)).length > limit) return { pt: at(lo), pages: [...container.children] as HTMLElement[] };
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (layout(container, s, blocks, at(mid)).length <= limit) lo = mid;
    else hi = mid;
  }
  const pages = layout(container, s, blocks, at(lo));
  return { pt: at(lo), pages };
}

/** Shows a sheet in `output`: `top` (messages, the revise form), its toolbar, then its pages. */
async function showSheet(output: HTMLElement, s: StoredCheatSheet, top: Node[] = []) {
  output.dataset.sheet = s.id;
  const pdfBtn = h('button', { type: 'button' }, 'Download PDF') as HTMLButtonElement;
  const htmlBtn = h('button', { type: 'button', class: 'secondary' }, 'Download HTML') as HTMLButtonElement;
  const paperSelect = h('select', { 'aria-label': 'Paper' }, h('option', { value: 'letter' }, 'Letter'), h('option', { value: 'a4' }, 'A4')) as HTMLSelectElement;
  const colsSelect = h('select', { 'aria-label': 'Columns' }, ...[3, 4, 5].map((n) => h('option', { value: String(n) }, `${n} columns`))) as HTMLSelectElement;
  paperSelect.value = s.paper;
  colsSelect.value = String(s.columns);
  const pagesSelect = pagesPicker(sheetPages(s));
  pagesSelect.setAttribute('aria-label', 'Max pages');
  const overInput = h('input', { type: 'checkbox' }) as HTMLInputElement;
  overInput.checked = Boolean(s.includeOver);
  const overToggle = h('label', { class: 'cs-over-toggle', title: 'Download the pages past the limit too' }, overInput, ' Include pages past the limit');
  overToggle.hidden = true;
  const fitNote = h('p', { class: 'status' });
  const missing = s.sheet.missing_topics.length
    ? h('p', { class: 'status', 'data-tone': 'error' }, `Not covered by your materials (capture those sections to include them): ${s.sheet.missing_topics.join('; ')}`)
    : null;
  const pagesEl = h('div', { class: 'cs-pages' });
  output.replaceChildren(
    ...top,
    h('div', { class: 'cs-toolbar' }, pdfBtn, htmlBtn, paperSelect, colsSelect, pagesSelect, overToggle),
    fitNote,
    missing ?? '',
    h('p', { class: 'hint' }, 'Download PDF opens the print dialog: choose “Save as PDF” as the destination. Hover over an item and click × to remove it; the rest re-flows to fit.'),
    h('div', { class: 'cs-preview' }, pagesEl),
  );
  if (missing) typeset(missing);

  let pt = MIN_PT;
  const render = async () => {
    const blocks = sheetBlocks(s, (gi, ii) => {
      s.sheet.groups[gi]!.items.splice(ii, 1);
      s.sheet.groups = s.sheet.groups.filter((g) => g.items.length);
      void saveCheatSheet(s).then(render);
    });
    await document.fonts.ready;
    const res = fit(pagesEl, s, blocks);
    pt = res.pt;
    const limit = sheetPages(s);
    const over = res.pages.slice(limit);
    const limitText = `${limit}-page limit`;
    for (const p of over) {
      p.classList.add('cs-page--over');
      p.prepend(h('span', { class: 'cs-over-label' }, s.includeOver ? `Over the ${limitText}: included in downloads` : `Over the ${limitText}: not included in downloads`));
    }
    overToggle.hidden = over.length === 0;
    if (over.length) {
      const n = over.reduce((a, p) => a + p.querySelectorAll('.cs-item').length, 0);
      const items = `${n} item${n === 1 ? '' : 's'}`;
      const pagesOver = `${over.length} more page${over.length === 1 ? '' : 's'}`;
      fitNote.dataset.tone = 'error';
      fitNote.textContent = s.includeOver
        ? `Too long for ${limit} page${limit === 1 ? '' : 's'} even at ${MIN_PT} pt: downloads include the ${items} past page ${limit} (${pagesOver}). Remove some items (×), raise the page limit, or try 5 columns.`
        : `Too long for ${limit} page${limit === 1 ? '' : 's'} even at ${MIN_PT} pt: ${items} past page ${limit} won’t be downloaded. Tick “Include pages past the limit” to keep them, remove some items (×), raise the page limit, or try 5 columns.`;
    } else {
      fitNote.dataset.tone = 'ok';
      fitNote.textContent = `Fits on ${res.pages.length} page${res.pages.length === 1 ? '' : 's'} at ${pt} pt.`;
    }
  };
  paperSelect.addEventListener('change', () => {
    s.paper = paperSelect.value as Paper;
    void saveCheatSheet(s).then(render);
  });
  colsSelect.addEventListener('change', () => {
    s.columns = Number(colsSelect.value);
    void saveCheatSheet(s).then(render);
  });
  pagesSelect.addEventListener('change', () => {
    s.maxPages = Number(pagesSelect.value);
    void saveCheatSheet(s).then(render);
  });
  overInput.addEventListener('change', () => {
    s.includeOver = overInput.checked;
    void saveCheatSheet(s).then(render);
  });

  const busy = async (btn: HTMLButtonElement, fn: () => Promise<void>) => {
    btn.disabled = true;
    try {
      await fn();
    } catch (e) {
      fitNote.dataset.tone = 'error';
      fitNote.textContent = `Download failed: ${errorMessage(e)}`;
    } finally {
      btn.disabled = false;
    }
  };
  htmlBtn.addEventListener('click', () =>
    void busy(htmlBtn, async () => downloadFile(`${fileBase(s)}.html`, new Blob([await standaloneHtml(s, pagesEl, pt)], { type: 'text/html' }))),
  );
  pdfBtn.addEventListener('click', () => void busy(pdfBtn, async () => printPdf(await standaloneHtml(s, pagesEl, pt))));

  await render();
}

/* ---------- Export ---------- */

const fileBase = (s: StoredCheatSheet) =>
  (s.sheet.title || 'cheat sheet')
    .replace(/[^\w\- ]+/g, '')
    .trim()
    .replace(/\s+/g, '-')
    .slice(0, 60) || 'cheat-sheet';

async function standaloneHtml(s: StoredCheatSheet, pagesEl: HTMLElement, pt: number): Promise<string> {
  const clone = pagesEl.cloneNode(true) as HTMLElement;
  if (!s.includeOver) [...clone.children].slice(sheetPages(s)).forEach((p) => p.remove());
  clone.querySelectorAll('.cs-page--over').forEach((p) => p.classList.remove('cs-page--over'));
  clone.querySelectorAll('.cs-remove, .cs-over-label').forEach((el) => el.remove());
  clone.style.setProperty('--cs-font', `${pt}pt`);
  const size = s.paper === 'a4' ? 'A4' : 'letter';
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(s.sheet.title)}</title>
<style>
${await katexCss()}
${sheetCss}
@page { size: ${size}; margin: 0; }
html, body { margin: 0; background: #fff; }
@media screen { body { background: #8a8a8a; padding: 18px 0; } .cs-page { box-shadow: 0 2px 10px rgba(0,0,0,.35); } }
@media print { .cs-pages { display: block; } .cs-page { break-after: page; } .cs-page:last-child { break-after: auto; } }
</style></head>
<body>${clone.outerHTML}</body></html>`;
}
