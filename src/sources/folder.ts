// Markdown folder source: notes as .md files in a folder on this computer (an
// Obsidian vault, a Git repo of notes, ...). The student picks the folder once with
// Chrome's read-only folder access, and usually the class's index note: only the notes
// it links to belong to the class (see indexNote.ts). Each Sync reads them again, brings
// in new and edited notes with the pictures they use, and drops notes no longer linked
// or whose file is gone. Nothing is uploaded; the files are only read.

import { h } from '../app/dom';
import { deleteAssets } from '../core/assets';
import { deleteFolderHandle, folderAccess, getFolderHandle, pickFolder, saveFolderHandle } from '../core/folderHandles';
import type { Section } from '../core/model';
import { newId } from '../core/spaces';
import { deleteUnit, listUnits, loadUnit, saveSectionUnit, uniqueLabel, updateUnitMeta, type UnitMeta } from '../core/storage';
import { fileToUnit, markdownToUnit, type FileUnit } from './fileUnits';
import { DOC_EXT, embeddedDocs, HEADING_SEP, linksInSections, noteSection, parseIndexNote, resolveNotePath, type IndexHeading } from './indexNote';
import { markdownImageRefs } from './markdown';
import type { SourceAdapter, SyncResult } from './types';

export interface FolderConfig {
  /** Key of the folder handle in IndexedDB. */
  handleId: string;
  folderName: string;
  subfolders: boolean;
  /** 'index': only the notes the index note links to. 'all': every note in the folder. Missing (older settings) = 'all'. */
  scope?: 'index' | 'all';
  /** Path of the class's index note in the folder. */
  indexNote?: string;
  /** Headings of the index note whose links to include (paths like "Unit 1 › Week 2"); empty = all. */
  sections?: string[];
  /** A path typed before folder picking existed (shown until a folder is chosen). */
  folder?: string;
}

const NOTE_EXT = /\.(md|markdown|mdown|mkd)$/i;
const IMAGE_TYPES: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };
const SKIP_DIR = /^(\.|node_modules$|__pycache__$)/; // .obsidian, .git, .trash, ...
const MAX_NOTES = 1000;
const MAX_ENTRIES = 20000;
const MAX_NOTE_BYTES = 5 * 1024 * 1024;
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const ext = (name: string) => (name.split('.').pop() ?? '').toLowerCase();
const noteLabel = (path: string) => (path.split('/').pop() ?? path).replace(NOTE_EXT, '').replace(/_+/g, ' ').trim();

/** Every file in the folder by path ("Week 1/Lecture.md"), skipping hidden folders. */
export async function listFolder(dir: FileSystemDirectoryHandle, signal?: AbortSignal): Promise<{ files: Map<string, FileSystemFileHandle>; truncated: boolean }> {
  const files = new Map<string, FileSystemFileHandle>();
  let truncated = false;
  const walk = async (d: FileSystemDirectoryHandle, prefix: string, depth: number) => {
    for await (const entry of (d as unknown as { values(): AsyncIterable<FileSystemHandle> }).values()) {
      if (signal?.aborted || files.size >= MAX_ENTRIES) return void (truncated ||= files.size >= MAX_ENTRIES);
      if (entry.kind === 'file') files.set(prefix + entry.name, entry as FileSystemFileHandle);
      else if (!SKIP_DIR.test(entry.name) && depth < 12) await walk(entry as FileSystemDirectoryHandle, `${prefix}${entry.name}/`, depth + 1);
    }
  };
  await walk(dir, '', 0);
  return { files, truncated };
}

/** "a/b" + "../c.png" → "a/c.png" (null if it leaves the folder). */
export function joinPath(dir: string, rel: string): string | null {
  const parts = dir ? dir.split('/') : [];
  for (const seg of rel.replace(/\\/g, '/').split('/')) {
    if (seg === '..') {
      if (!parts.length) return null;
      parts.pop();
    } else if (seg && seg !== '.') parts.push(seg);
  }
  return parts.join('/');
}

/**
 * Finds the file an image reference in `notePath` means: relative to the note, then
 * to the folder (Obsidian's "absolute" links), then by file name anywhere in the
 * folder (Obsidian's shortest links). Case is ignored if nothing matches exactly.
 */
export function resolveImagePath(notePath: string, src: string, paths: string[]): string | null {
  const noteDir = notePath.includes('/') ? notePath.slice(0, notePath.lastIndexOf('/')) : '';
  const cleaned = src.replace(/^\/+/, '').split(/[?#]/)[0]!;
  const want = [joinPath(noteDir, cleaned), joinPath('', cleaned)].filter((p): p is string => !!p);
  const set = new Set(paths);
  for (const p of want) if (set.has(p)) return p;
  const lower = new Map(paths.map((p) => [p.toLowerCase(), p]));
  for (const p of want) if (lower.has(p.toLowerCase())) return lower.get(p.toLowerCase())!;
  const name = (cleaned.split('/').pop() ?? '').toLowerCase();
  if (!name) return null;
  const byName = paths.filter((p) => (p.split('/').pop() ?? '').toLowerCase() === name);
  // Prefer the closest one to the note.
  byName.sort((a, b) => Number(!b.startsWith(noteDir)) - Number(!a.startsWith(noteDir)) || a.length - b.length);
  return byName[0] ?? null;
}

const unitAssets = (s: Section | null) => (s?.blocks ?? []).flatMap((b) => ('body' in b ? b.body.images.map((i) => i.url ?? '') : []));

/** One item to sync: a note, or one heading's part of a note. */
interface Entry {
  key: string;
  path: string;
  heading: string | null;
  /** Index headings it sits under (index mode). */
  under?: string;
  /** A linked PDF, PowerPoint or Word file, imported like Add files does. */
  file?: boolean;
}

const MAX_DOC_BYTES = 200 * 1024 * 1024;

const fileText = async (h: FileSystemFileHandle) => {
  const file = await h.getFile();
  if (file.size > MAX_NOTE_BYTES) throw new Error('too large to be a note (over 5 MB)');
  return { file, text: await file.text() };
};

/** What the index note selects: the notes (or note parts) it links to, in order, and the links that lead nowhere. */
export async function indexEntries(files: Map<string, FileSystemFileHandle>, indexPath: string, sections: string[] | undefined) {
  const notePaths = [...files.keys()].filter((p) => NOTE_EXT.test(p));
  const docPaths = [...files.keys()].filter((p) => DOC_EXT.test(p));
  const { text } = await fileText(files.get(indexPath)!);
  const parsed = parseIndexNote(text);
  const entries: Entry[] = [];
  const missing: string[] = [];
  const keys = new Set<string>();
  for (const link of linksInSections(parsed.links, sections)) {
    const path = link.file ? resolveImagePath(indexPath, link.target, docPaths) : resolveNotePath(indexPath, link.target, notePaths);
    if (!path) {
      missing.push(link.target);
      continue;
    }
    const key = link.heading ? `${path}#${link.heading}` : path;
    if (path === indexPath || keys.has(key)) continue;
    keys.add(key);
    entries.push({ key, path, heading: link.heading, under: link.under.join(HEADING_SEP), file: link.file });
  }
  return { entries, missing, headings: parsed.headings, linkCount: parsed.links.length };
}

/**
 * Adds the PDFs, PowerPoints and Word files the notes embed (![[Lecture 4.pdf]]), each
 * right after the first note that embeds it, unless it's already an item.
 */
async function withEmbeddedDocs(entries: Entry[], files: Map<string, FileSystemFileHandle>): Promise<Entry[]> {
  const docPaths = [...files.keys()].filter((p) => DOC_EXT.test(p));
  if (!docPaths.length) return entries;
  const taken = new Set(entries.map((e) => e.key));
  const out: Entry[] = [];
  for (const e of entries) {
    out.push(e);
    if (e.file) continue;
    let text: string | null = null;
    try {
      const whole = (await fileText(files.get(e.path)!)).text;
      text = e.heading ? noteSection(whole, e.heading) : whole;
    } catch {
      /* reported when the note itself is read */
    }
    for (const target of text ? embeddedDocs(text) : []) {
      const path = resolveImagePath(e.path, target, docPaths);
      if (!path || taken.has(path)) continue;
      taken.add(path);
      out.push({ key: path, path, heading: null, under: e.under, file: true });
    }
  }
  return out;
}

async function syncFolder(
  space: string,
  sourceId: string,
  dir: FileSystemDirectoryHandle,
  config: FolderConfig,
  onProgress: (m: string) => void,
  signal: AbortSignal,
): Promise<SyncResult> {
  const res: SyncResult = { added: 0, updated: 0, failed: [], removed: 0, unchanged: 0 };
  const useIndex = config.scope === 'index';
  if (useIndex && !config.indexNote) return { ...res, message: 'Choose this class’s index note in the source’s Settings first.' };
  onProgress(`Reading ${dir.name}…`);
  const { files, truncated } = await listFolder(dir, signal);
  const paths = [...files.keys()];
  const imagePaths = paths.filter((p) => ext(p) in IMAGE_TYPES);
  let entries: Entry[];
  if (useIndex) {
    if (!files.has(config.indexNote!)) return { ...res, message: `The index note “${config.indexNote}” isn’t in ${dir.name} any more. Choose it again in Settings.` };
    const idx = await indexEntries(files, config.indexNote!, config.sections);
    entries = idx.entries;
    if (idx.missing.length) res.failed.push(`Linked from the index but not found: ${idx.missing.slice(0, 8).join(', ')}${idx.missing.length > 8 ? ` and ${idx.missing.length - 8} more` : ''}`);
    if (!entries.length) res.message = `The index note links to no notes or files${config.sections?.length ? ' under the chosen headings' : ''}.`;
  } else {
    const subfolders = config.subfolders !== false;
    entries = paths
      .filter((p) => NOTE_EXT.test(p) && (subfolders || !p.includes('/')))
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
      .map((p) => ({ key: p, path: p, heading: null }));
    if (!entries.length) res.message = `No markdown (.md) notes found in ${dir.name}${subfolders ? '' : ' (subfolders are off in Settings)'}.`;
  }
  entries = await withEmbeddedDocs(entries, files);
  if (entries.length > MAX_NOTES) {
    res.failed.push(`Only the first ${MAX_NOTES} of ${entries.length} notes were read. Use an index note so only this class’s notes are read.`);
    entries = entries.slice(0, MAX_NOTES);
  }

  const all = await listUnits(space);
  const mine = all.filter((m) => m.source === sourceId);
  const byKey = new Map(mine.filter((m) => m.origin).map((m) => [m.origin!.key, m]));
  const labels = new Set(all.map((m) => m.unit));
  const seen = new Set<string>();

  /** An unchanged unit; it still moves if the index lists it elsewhere now. */
  const keep = async (old: UnitMeta, order: number) => {
    res.unchanged!++;
    if (old.order !== order) await updateUnitMeta(space, old.unit, { order });
  };

  /** Saves a built unit, replacing the one it came from before (and that one's pictures). */
  const store = async (old: UnitMeta | undefined, unit: FileUnit, wanted: string, order: number, key: string, version: string) => {
    const label = old?.unit ?? uniqueLabel(wanted, labels);
    labels.add(label);
    if (old) await deleteAssets(unitAssets(await loadUnit(space, old.unit)));
    const meta: UnitMeta = { space, unit: label, title: unit.title, source: sourceId, order, fetchedAt: new Date().toISOString(), origin: { key, version } };
    const section: Section = { space, source: sourceId, unit: label, title: unit.title, zyBook: null, chapter: 0, section: 0, subject: null, blocks: unit.blocks };
    await saveSectionUnit(meta, section);
    if (old) res.updated++;
    else res.added++;
    onProgress(`${old ? '↻' : '✓'} ${key}`);
  };

  for (const [i, { key, path, heading, file: isDoc }] of entries.entries()) {
    if (signal.aborted) break;
    try {
      if (isDoc) {
        // A linked PDF / PowerPoint / Word file: re-imported only when the file changes.
        const doc = await files.get(path)!.getFile();
        if (doc.size > MAX_DOC_BYTES) throw new Error('too large (over 200 MB)');
        seen.add(key);
        const version = `${doc.lastModified}:${doc.size}`;
        const old = byKey.get(key);
        if (old && old.origin!.version === version) {
          await keep(old, i);
          continue;
        }
        const unit = await fileToUnit(doc, space, onProgress);
        await store(old, unit, unit.label, i, key, version);
        continue;
      }
      const { file, text: whole } = await fileText(files.get(path)!);
      const text = heading ? noteSection(whole, heading) : whole;
      if (text === null) throw new Error(`no heading “${heading}” in this note`);
      if (!text.trim()) continue; // empty notes (e.g. a fresh "Untitled.md") are skipped
      seen.add(key);
      // The pictures it uses, so editing or replacing one counts as a change too.
      const images = new Map<string, File>();
      for (const src of markdownImageRefs(text)) {
        if (/^[a-z]+:/i.test(src)) continue;
        const p = resolveImagePath(path, src, imagePaths);
        const img = p ? await files.get(p)!.getFile() : null;
        if (img && img.size <= MAX_IMAGE_BYTES) images.set(src, img);
      }
      const version = [`${file.lastModified}:${file.size}`, ...[...images.values()].map((f) => `${f.name}:${f.lastModified}:${f.size}`)].join('|');
      const old = byKey.get(key);
      if (old && old.origin!.version === version) {
        await keep(old, i);
        continue;
      }
      const wanted = heading ? `${noteLabel(path)}${HEADING_SEP}${heading}` : noteLabel(path);
      const unit = await markdownToUnit(text, wanted, space, async (src) => {
        const f = images.get(src);
        return f ? new Blob([await f.arrayBuffer()], { type: IMAGE_TYPES[ext(f.name)] }) : null;
      });
      await store(old, unit, wanted, i, key, version);
    } catch (e) {
      res.failed.push(`${key}: ${message(e)}`);
      if (byKey.has(key)) seen.add(key); // keep what was there before
    }
  }

  // Notes whose file was deleted, moved out or emptied. Only after a complete read.
  if (!signal.aborted && !truncated) {
    for (const m of mine) {
      if (m.origin && seen.has(m.origin.key)) continue;
      await deleteAssets(unitAssets(await loadUnit(space, m.unit)));
      await deleteUnit(space, m.unit);
      res.removed!++;
      onProgress(`− ${m.origin?.key ?? m.unit} (${useIndex ? 'no longer linked from the index or its notes' : 'no longer in the folder'})`);
    }
  }
  return res;
}

export const folderAdapter: SourceAdapter<FolderConfig> = {
  kind: 'markdown',
  label: 'Folder of markdown files',
  description: 'Notes as .md files on your computer (e.g. an Obsidian vault): the ones linked from the class’s index note. Edited notes are picked up on every sync.',
  status: 'auto',
  choosable: true,
  defaults: () => ({ handleId: newId('folder'), folderName: '', subfolders: true, scope: 'index', indexNote: '', sections: [] }),
  summary: (c) => {
    if (!c.folderName) return c.folder ? `${c.folder} · choose the folder in Settings` : 'no folder chosen yet';
    if (c.scope !== 'index') return `${c.folderName} · every note${c.subfolders === false ? ' (top level only)' : ''}`;
    if (!c.indexNote) return `${c.folderName} · choose the index note in Settings`;
    const n = c.sections?.length ?? 0;
    return `${c.folderName} · notes linked from ${noteLabel(c.indexNote)}${n ? ` (${n} heading${n === 1 ? '' : 's'})` : ''}`;
  },
  form: folderForm,
  async sync({ space, source, onProgress, signal }) {
    const c = source.config;
    const dir = c.handleId ? await getFolderHandle(c.handleId) : null;
    if (!dir) return { added: 0, updated: 0, failed: [], message: 'Choose the notes folder in this source’s Settings first.' };
    if (!(await folderAccess(dir, true))) return { added: 0, updated: 0, failed: [], message: `Pluset needs permission to view “${dir.name}”. Click Sync and choose Allow.` };
    try {
      return await syncFolder(space.id, source.id, dir, c, onProgress, signal);
    } catch (e) {
      if (e instanceof DOMException && e.name === 'NotFoundError') return { added: 0, updated: 0, failed: [], message: `The folder “${dir.name}” can’t be found any more (moved or deleted?). Choose it again in Settings.` };
      throw e;
    }
  },

  async canSyncQuietly(c) {
    const dir = c.handleId ? await getFolderHandle(c.handleId).catch(() => null) : null;
    return !!dir && (await folderAccess(dir, false));
  },

  async forget(c) {
    if (c.handleId) await deleteFolderHandle(c.handleId).catch(() => {});
  },
};

/* ---------- Settings form ---------- */

function folderForm(config: FolderConfig, onChange: (c: FolderConfig) => void): HTMLElement {
  let c: FolderConfig = {
    ...config,
    handleId: config.handleId || newId('folder'),
    folderName: config.folderName ?? '',
    subfolders: config.subfolders !== false,
    scope: config.scope ?? (config.folderName ? 'all' : 'index'),
  };
  const set = (patch: Partial<FolderConfig>) => {
    c = { ...c, ...patch };
    onChange(c);
  };
  let files: Map<string, FileSystemFileHandle> | null = null;

  const name = h('strong', { class: 'src-folder__name' }, c.folderName || 'No folder chosen yet');
  const status = h('p', { class: 'status', role: 'status' });
  const say = (text: string, tone: 'ok' | 'error' | 'info' = 'info') => {
    status.textContent = text;
    status.dataset.tone = tone;
  };
  const pick = h('button', { type: 'button', class: 'secondary' }, c.folderName ? 'Choose a different folder…' : 'Choose folder…') as HTMLButtonElement;

  // Which notes belong to the class.
  const scopeIndex = h('input', { type: 'radio', name: `scope-${c.handleId}`, value: 'index' }) as HTMLInputElement;
  const scopeAll = h('input', { type: 'radio', name: `scope-${c.handleId}`, value: 'all' }) as HTMLInputElement;
  scopeIndex.checked = c.scope === 'index';
  scopeAll.checked = c.scope === 'all';

  const listId = `notes-${c.handleId}`;
  const indexInput = h('input', { type: 'text', list: listId, placeholder: 'Start typing the note’s name, e.g. ME2250 index', spellcheck: 'false', autocomplete: 'off' }) as HTMLInputElement;
  indexInput.value = c.indexNote ?? '';
  const datalist = h('datalist', { id: listId });
  const load = h('button', { type: 'button', class: 'secondary' }, 'Show my notes') as HTMLButtonElement;
  load.hidden = true;
  const sectionsBox = h('div', { class: 'src-sections' });
  const preview = h('p', { class: 'hint' });
  const indexPart = h(
    'div',
    { class: 'src-form' },
    h('label', { class: 'field' }, h('span', {}, 'Index note (the note that links to all of this class’s notes)'), indexInput),
    datalist,
    load,
    preview,
    sectionsBox,
  );
  const sub = h('input', { type: 'checkbox' }) as HTMLInputElement;
  sub.checked = c.subfolders !== false;
  sub.addEventListener('change', () => set({ subfolders: sub.checked }));
  const allPart = h('label', { class: 'check' }, sub, ' Include notes in subfolders');

  const showScope = () => {
    indexPart.hidden = c.scope !== 'index';
    allPart.hidden = c.scope !== 'all';
  };
  const chooser = h(
    'div',
    { class: 'src-form' },
    h('span', { class: 'field' }, 'Which notes belong to this class?'),
    h('label', { class: 'check' }, scopeIndex, h('span', {}, h('b', {}, 'The notes linked from an index note'), ' (recommended for a vault with other classes in it)')),
    indexPart,
    h('label', { class: 'check' }, scopeAll, h('span', {}, h('b', {}, 'Every note in the folder'))),
    allPart,
  );
  chooser.hidden = !c.folderName;
  for (const r of [scopeIndex, scopeAll])
    r.addEventListener('change', () => {
      set({ scope: r.value as 'index' | 'all' });
      showScope();
      if (c.scope === 'index') void loadNotes(false);
    });
  showScope();

  /** Reads the folder's note list (for the suggestions). `ask`: may show Chrome's permission prompt. */
  async function loadNotes(ask: boolean): Promise<void> {
    const dir = await getFolderHandle(c.handleId).catch(() => null);
    if (!dir) return;
    if (!(await folderAccess(dir, ask))) {
      load.hidden = false;
      preview.textContent = 'Click “Show my notes” to let Pluset list the notes in the folder.';
      return;
    }
    load.hidden = true;
    preview.textContent = 'Reading the folder…';
    files = (await listFolder(dir)).files;
    const notes = [...files.keys()].filter((p) => NOTE_EXT.test(p)).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    datalist.replaceChildren(...notes.slice(0, 5000).map((p) => h('option', { value: p })));
    preview.textContent = c.indexNote ? '' : `${notes.length} notes in the folder. Pick the one that links to this class’s notes.`;
    if (c.indexNote) await showIndex();
  }
  load.addEventListener('click', () => void loadNotes(true));

  /** Checks the typed index note, and lists its headings to choose from. */
  async function showIndex(): Promise<void> {
    sectionsBox.replaceChildren();
    if (!files) return;
    const notes = [...files.keys()].filter((p) => NOTE_EXT.test(p));
    const typed = indexInput.value.trim();
    const path = typed ? (files.has(typed) ? typed : resolveNotePath('', typed, notes)) : null;
    if (!path) {
      preview.textContent = typed ? `No note called “${typed}” in the folder.` : '';
      set({ indexNote: '', sections: [] });
      return;
    }
    if (path !== c.indexNote) set({ indexNote: path, sections: [] });
    const idx = await indexEntries(files, path, undefined);
    const linked = idx.entries.filter((e) => !e.file);
    const docs = idx.entries.length - linked.length;
    const whole = new Set(linked.map((e) => e.path)).size;
    preview.textContent = `${path} links to ${plural(linked.length, 'note')}${whole < linked.length ? ` (parts of ${whole})` : ''}${docs ? ` and ${plural(docs, 'PDF or slide file')}` : ''}.${idx.missing.length ? ` ${idx.missing.length} link${idx.missing.length === 1 ? ' leads' : 's lead'} to notes that don’t exist: ${idx.missing.slice(0, 5).join(', ')}${idx.missing.length > 5 ? '…' : ''}.` : ''}`;
    // Count the notes that exist under each heading.
    const headings = idx.headings.map((hd) => ({ ...hd, links: idx.entries.filter((e) => e.under === hd.path || e.under!.startsWith(hd.path + HEADING_SEP)).length }));
    const withLinks = headings.filter((hd) => hd.links > 0);
    if (withLinks.length > 1) sectionsBox.append(sectionPicker(withLinks));
  }

  function sectionPicker(headings: IndexHeading[]): HTMLElement {
    const chosen = new Set(c.sections ?? []);
    const all = !chosen.size;
    const boxes = headings.map((hd) => {
      const box = h('input', { type: 'checkbox', value: hd.path }) as HTMLInputElement;
      box.checked = all || chosen.has(hd.path) || chosen.has(`=${hd.path}`) || [...chosen].some((s) => hd.path.startsWith(s + HEADING_SEP));
      return { hd, box };
    });
    const update = (changed: { hd: IndexHeading; box: HTMLInputElement }) => {
      // Ticking or unticking a heading does the same to the headings under it.
      for (const b of boxes) if (b.hd.path.startsWith(changed.hd.path + HEADING_SEP)) b.box.checked = changed.box.checked;
      const ticked = boxes.filter((b) => b.box.checked);
      // All ticked = everything (so headings added to the index later are included). Otherwise a
      // fully ticked heading is stored once for itself and all under it; a partly ticked one keeps
      // only the links directly under it ("=path").
      const sections: string[] = [];
      for (const b of ticked) {
        if (ticked.some((o) => o !== b && b.hd.path.startsWith(o.hd.path + HEADING_SEP) && boxes.filter((x) => x.hd.path.startsWith(o.hd.path + HEADING_SEP)).every((x) => x.box.checked))) continue;
        const whole = boxes.filter((x) => x.hd.path.startsWith(b.hd.path + HEADING_SEP)).every((x) => x.box.checked);
        sections.push(whole ? b.hd.path : `=${b.hd.path}`);
      }
      set({ sections: ticked.length === boxes.length ? [] : sections });
    };
    for (const b of boxes) b.box.addEventListener('change', () => update(b));
    const minLevel = Math.min(...headings.map((hd) => hd.level));
    return h(
      'div',
      { class: 'field' },
      h('span', {}, 'Only the notes under these headings of the index (untick what isn’t part of this class):'),
      ...boxes.map(({ hd, box }) =>
        h('label', { class: 'check', style: `margin-left: ${(hd.level - minLevel) * 18}px` }, box, ` ${hd.path.split(HEADING_SEP).pop()} `, h('span', { class: 'zy-muted' }, `(${hd.links})`)),
      ),
    );
  }
  indexInput.addEventListener('change', () => void showIndex());
  indexInput.addEventListener('input', () => {
    if (files?.has(indexInput.value.trim())) void showIndex();
  });

  pick.addEventListener('click', async () => {
    try {
      const dir = await pickFolder();
      if (!dir) return;
      await saveFolderHandle(c.handleId, dir);
      set({ folderName: dir.name, indexNote: '', sections: [] });
      indexInput.value = '';
      name.textContent = dir.name;
      pick.textContent = 'Choose a different folder…';
      chooser.hidden = false;
      say(`Pluset only reads “${dir.name}”. It never changes or uploads your notes.`, 'ok');
      if (c.scope === 'index') await loadNotes(false);
    } catch (e) {
      say(message(e), 'error');
    }
  });
  if (c.folderName && c.scope === 'index') void loadNotes(false);

  return h(
    'div',
    { class: 'src-form' },
    h('p', { class: 'hint' }, 'Pick the folder with your notes (your Obsidian vault is fine), then the note that links to this class’s notes. Only those notes, and the pictures they use, are read.'),
    h('div', { class: 'src-folder' }, name, pick),
    status,
    chooser,
    c.folder && !c.folderName ? h('p', { class: 'hint' }, `You entered ${c.folder} before. Choose that folder above.`) : '',
    h('p', { class: 'hint' }, 'After Chrome restarts it may ask once more to let Pluset view the folder. Choose “Allow on every visit” so new and edited notes come in on their own when you open the class.'),
  );
}

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
