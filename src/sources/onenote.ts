// OneNote source: the pages of chosen OneNote sections, read from the OneNote desktop app on the
// student's Windows computer. OneNote exports each page as a PDF and draws the handwriting itself,
// so pages that are mostly ink come in looking like they do in OneNote. Each Sync brings in new
// pages, re-imports changed ones and drops ones that were deleted. Read-only.
//
// Obsidian on Windows reaches the OneNote app itself (obsidian/onenoteBridge.ts); the browser
// extension through the Pluset helper (onenoteHelper.ts). Elsewhere (Obsidian on a Mac, Linux
// or a phone) this source syncs elsewhere.

import { h } from '../app/dom';
import { fileToUnit, pdfVersion } from './fileUnits';
import type { SourceAdapter, SyncResult } from './types';
import { syncUnits, type SyncItem } from './unitSync';

/** One notebook, section group, section or page, as OneNote lists them (in its order). */
export interface OneNoteItem {
  kind: 'notebook' | 'group' | 'section' | 'page';
  id: string;
  name: string;
  /** The notebook, group or section it's in (null for a notebook). */
  parent: string | null;
  /** ISO time it last changed. */
  modified: string;
  /** For a page: 1, or 2 and 3 for subpages. */
  level?: string;
  /** A password-protected section that's locked: its pages can't be read until it's unlocked in OneNote. */
  locked?: boolean;
}

/** What reaches the OneNote app. */
export interface OneNoteBridge {
  /** The open notebooks, down to their pages. */
  list(signal?: AbortSignal): Promise<OneNoteItem[]>;
  /** A page as a PDF, drawn by OneNote. */
  exportPage(id: string, signal?: AbortSignal): Promise<Uint8Array>;
}

export class OneNoteError extends Error {}

export interface SectionRef {
  id: string;
  /** Notebook, section groups and section names, to find the section again if its ID changes. */
  path: string[];
}

export interface OneNoteConfig {
  sections: SectionRef[];
  /** From before sync existed: a link to the notebook, kept for reference. */
  notebookUrl?: string;
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Every item's path: the names of the notebook, groups and section it's in, and its own. */
export function itemPaths(items: OneNoteItem[]): Map<string, string[]> {
  const byId = new Map(items.map((i) => [i.id, i]));
  const paths = new Map<string, string[]>();
  const pathOf = (i: OneNoteItem, depth = 0): string[] => {
    const known = paths.get(i.id);
    if (known) return known;
    const parent = i.parent ? byId.get(i.parent) : undefined;
    const p = [...(parent && depth < 20 ? pathOf(parent, depth + 1) : []), i.name];
    paths.set(i.id, p);
    return p;
  };
  for (const i of items) pathOf(i);
  return paths;
}

const samePath = (a: string[], b: string[]) => a.length === b.length && a.every((x, k) => x === b[k]);

/** The section a saved choice points at: by ID, or by its path if the ID changed. */
export function findSection(items: OneNoteItem[], ref: SectionRef, paths = itemPaths(items)): OneNoteItem | null {
  const sections = items.filter((i) => i.kind === 'section');
  return sections.find((s) => s.id === ref.id) ?? sections.find((s) => samePath(paths.get(s.id) ?? [], ref.path)) ?? null;
}

/** A section's pages, in OneNote's order. */
export const sectionPages = (items: OneNoteItem[], sectionId: string) => items.filter((i) => i.kind === 'page' && i.parent === sectionId);

/** A page's version: changes when it's edited or renamed (and when how it's imported changes). */
export const pageVersion = (p: OneNoteItem) => pdfVersion(`onenote1|${p.modified}|${p.name}`);

/** A page's label: its title, or a stand-in for an untitled one. */
export const pageLabel = (p: OneNoteItem) => (p.name.replace(/\s+/g, ' ').trim().replace(/^[.\s]+$/, '') || 'Untitled page');

export const sectionName = (ref: SectionRef) => ref.path[ref.path.length - 1] ?? 'section';

function summary(c: OneNoteConfig): string {
  const names = (c.sections ?? []).map(sectionName);
  if (!names.length) return 'no section chosen yet';
  return names.length <= 3 ? names.join(', ') : `${names.slice(0, 2).join(', ')} and ${names.length - 2} more`;
}

const defaults = (): OneNoteConfig => ({ sections: [] });

async function syncSections(bridge: OneNoteBridge, space: string, sourceId: string, c: OneNoteConfig, onProgress: (m: string) => void, signal: AbortSignal): Promise<SyncResult> {
  const res: SyncResult = { added: 0, updated: 0, failed: [], removed: 0, unchanged: 0 };
  if (!c.sections?.length) return { ...res, message: 'Choose the OneNote sections with this class’s notes in this source’s Settings first.', needsSetup: true };
  onProgress('Reading your notebooks from OneNote…');
  const items = await bridge.list(signal);
  const paths = itemPaths(items);
  let complete = true;
  const pages: OneNoteItem[] = [];
  // Each page in the library under its section's path, less what every chosen section shares
  // (the notebook, when they're all in one), but always its section's name.
  const folders = new Map<string, string[]>();
  const sectionPaths = c.sections.map((ref) => ref.path);
  let shared = 0;
  while (sectionPaths.every((p) => p.length - 1 > shared && p[shared] === sectionPaths[0]![shared])) shared++;
  for (const ref of c.sections) {
    const section = findSection(items, ref, paths);
    if (!section) {
      complete = false;
      res.failed.push(`${ref.path.join(' › ')}: not found in OneNote. Is its notebook open in the OneNote app?`);
    } else if (section.locked) {
      complete = false;
      res.failed.push(`${ref.path.join(' › ')}: locked with a password. Unlock it in OneNote, then sync again.`);
    } else {
      const folder = (paths.get(section.id) ?? ref.path).slice(Math.min(shared, ref.path.length - 1));
      for (const p of sectionPages(items, section.id)) {
        pages.push(p);
        folders.set(p.id, folder);
      }
    }
  }
  const syncItems: SyncItem[] = pages.map((p) => ({
    key: p.id,
    folder: folders.get(p.id),
    // Subpages (level 2 and 3) sit under the page before them, as in OneNote.
    depth: Math.max(0, Math.min(2, (Number(p.level) || 1) - 1)),
    prepare: async () => ({
      version: pageVersion(p),
      label: pageLabel(p),
      build: async () => {
        onProgress(`Exporting ${pageLabel(p)} from OneNote…`);
        const pdf = await bridge.exportPage(p.id, signal);
        const unit = await fileToUnit(new File([pdf as BlobPart], 'page.pdf', { type: 'application/pdf' }), space, (m) => onProgress(m.replace(/^page\.pdf/, pageLabel(p))));
        return { ...unit, label: pageLabel(p), title: pageLabel(p) };
      },
    }),
  }));
  await syncUnits({
    space,
    sourceId,
    items: syncItems,
    complete: () => complete,
    goneReason: 'deleted in OneNote, or its section was taken out of this class',
    name: (key) => {
      const p = pages.find((x) => x.id === key);
      return p && pageLabel(p);
    },
    onProgress,
    signal,
    res,
  });
  if (complete && !pages.length) res.message = 'The chosen sections have no pages yet.';
  return res;
}

/** Where OneNote syncs, said wherever it can't. */
export const ONENOTE_ELSEWHERE = 'OneNote syncs on your Windows computer, where the OneNote app is: in Obsidian there, or in the Pluset browser extension. What it brings in shows up here.';

const QUIET_EVERY = 10 * 60_000; // checking on its own: at most every 10 minutes
let lastQuiet = 0;

/**
 * The OneNote source. With a bridge (Obsidian on Windows) it syncs; without one, `elsewhere` says
 * where it does, and its Settings only show what's chosen.
 */
export function onenoteAdapter(bridge: OneNoteBridge | null, elsewhere: string): SourceAdapter<OneNoteConfig> {
  return {
    kind: 'onenote',
    label: 'OneNote',
    description: 'Sections of a OneNote notebook (handwriting and drawings included), read from the OneNote app on your Windows computer.',
    status: 'auto',
    ...(bridge ? {} : { syncsElsewhere: elsewhere }),
    choosable: true,
    defaults,
    summary,
    form: (config, onChange) => (bridge ? onenoteForm(bridge, config, onChange) : elsewhereForm(config, elsewhere)),
    ...(bridge
      ? {
          async sync({ space, source, onProgress, signal }) {
            try {
              return await syncSections(bridge, space.id, source.id, { ...defaults(), ...source.config }, onProgress, signal);
            } catch (e) {
              if (e instanceof OneNoteError) return { added: 0, updated: 0, failed: [], message: e.message };
              throw e;
            }
          },
          async canSyncQuietly(c: OneNoteConfig) {
            if (!c.sections?.length || Date.now() - lastQuiet < QUIET_EVERY) return false;
            lastQuiet = Date.now();
            return true;
          },
        }
      : {}),
  };
}

/* ---------- Settings ---------- */

function elsewhereForm(c: OneNoteConfig, elsewhere: string): HTMLElement {
  const chosen = c.sections ?? [];
  return h(
    'div',
    { class: 'src-form' },
    h('p', { class: 'hint' }, elsewhere),
    chosen.length ? h('p', {}, `Sections: ${chosen.map((s) => s.path.join(' › ')).join('; ')}`) : '',
  );
}

function onenoteForm(bridge: OneNoteBridge, config: OneNoteConfig, onChange: (c: OneNoteConfig) => void): HTMLElement {
  let c: OneNoteConfig = { ...defaults(), ...config, sections: config.sections ?? [] };
  const status = h('p', { class: 'status', role: 'status' });
  const tree = h('div', { class: 'src-sections' });
  const reload = h('button', { type: 'button', class: 'secondary' }, 'Read notebooks again') as HTMLButtonElement;
  const say = (text: string, tone: 'ok' | 'error' | 'info' = 'info') => {
    status.textContent = text;
    status.dataset.tone = tone;
  };

  async function load(): Promise<void> {
    reload.disabled = true;
    say('Reading your notebooks from OneNote…');
    try {
      const items = await bridge.list();
      const paths = itemPaths(items);
      // Saved choices whose section moved get its new ID; ones that are gone are kept (and listed).
      const fixed = c.sections.map((ref) => {
        const s = findSection(items, ref, paths);
        return s ? { id: s.id, path: paths.get(s.id)! } : ref;
      });
      if (JSON.stringify(fixed) !== JSON.stringify(c.sections)) {
        c = { ...c, sections: fixed };
        onChange(c);
      }
      const notebooks = items.filter((i) => i.kind === 'notebook');
      say(notebooks.length ? `${notebooks.length} notebook${notebooks.length === 1 ? '' : 's'} open in OneNote. Tick the sections with this class’s notes.` : 'No notebooks are open in OneNote. Open the class’s notebook in the OneNote app, then read them again.', notebooks.length ? 'ok' : 'error');
      tree.replaceChildren(picker(items, paths));
    } catch (e) {
      say(message(e), 'error');
    } finally {
      reload.disabled = false;
    }
  }

  function picker(items: OneNoteItem[], paths: Map<string, string[]>): HTMLElement {
    const chosen = new Set(c.sections.map((s) => s.id));
    const pageCount = new Map<string, number>();
    for (const i of items) if (i.kind === 'page' && i.parent) pageCount.set(i.parent, (pageCount.get(i.parent) ?? 0) + 1);
    const rows: HTMLElement[] = [];
    const walk = (parent: string | null, depth: number) => {
      for (const i of items) {
        if (i.parent !== parent || i.kind === 'page') continue;
        const indent = `margin-left: ${depth * 18}px`;
        if (i.kind !== 'section') {
          rows.push(h('div', { class: 'hint', style: indent }, i.name));
          walk(i.id, depth + 1);
          continue;
        }
        const box = h('input', { type: 'checkbox' }) as HTMLInputElement;
        box.checked = chosen.has(i.id);
        box.addEventListener('change', () => {
          const others = c.sections.filter((s) => s.id !== i.id);
          c = { ...c, sections: box.checked ? [...others, { id: i.id, path: paths.get(i.id) ?? [i.name] }] : others };
          onChange(c);
        });
        const n = pageCount.get(i.id) ?? 0;
        rows.push(h('label', { class: 'check', style: indent }, box, ` ${i.name}`, h('span', { class: 'hint' }, ` · ${i.locked ? 'locked' : `${n} page${n === 1 ? '' : 's'}`}`)));
      }
    };
    walk(null, 0);
    // Chosen sections that aren't open in OneNote now: shown, so they can be taken out.
    const missing = c.sections.filter((ref) => !items.some((i) => i.id === ref.id));
    const missingRows = missing.map((ref) => {
      const box = h('input', { type: 'checkbox' }) as HTMLInputElement;
      box.checked = true;
      box.addEventListener('change', () => {
        c = { ...c, sections: box.checked ? [...c.sections.filter((s) => s.id !== ref.id), ref] : c.sections.filter((s) => s.id !== ref.id) };
        onChange(c);
      });
      return h('label', { class: 'check' }, box, ` ${ref.path.join(' › ')}`, h('span', { class: 'hint' }, ' · not open in OneNote'));
    });
    return h(
      'div',
      { class: 'field' },
      h('span', {}, 'Sections to sync:'),
      ...rows,
      ...(missingRows.length ? [h('p', { class: 'status', 'data-tone': 'error' }, 'Some chosen sections aren’t open in OneNote. Open their notebook in the OneNote app and read the notebooks again, or untick them:'), ...missingRows] : []),
    );
  }

  void load();
  reload.addEventListener('click', () => void load());
  return h(
    'div',
    { class: 'src-form' },
    h('p', { class: 'hint' }, 'Pluset reads the notebooks open in the OneNote app on this computer. Each page comes in as OneNote shows it, handwriting and drawings included. Pluset never changes your notebooks.'),
    status,
    tree,
    h('div', { class: 'src-folder' }, reload),
  );
}
