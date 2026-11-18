// Markdown folder source: notes as .md files in a folder on this computer (an
// Obsidian vault, a Git repo of notes, ...). The student picks the folder once with
// Chrome's read-only folder access; each Sync reads it again, brings in new and edited
// notes with the pictures they use, and drops notes whose file is gone. Nothing is
// uploaded; the files are only read.

import { h } from '../app/dom';
import { deleteAssets } from '../core/assets';
import { deleteFolderHandle, folderAccess, getFolderHandle, pickFolder, saveFolderHandle } from '../core/folderHandles';
import type { Section } from '../core/model';
import { newId } from '../core/spaces';
import { deleteUnit, listUnits, loadUnit, saveSectionUnit, uniqueLabel, type UnitMeta } from '../core/storage';
import { markdownToUnit } from './fileUnits';
import { markdownImageRefs } from './markdown';
import type { SourceAdapter, SyncResult } from './types';

export interface FolderConfig {
  /** Key of the folder handle in IndexedDB. */
  handleId: string;
  folderName: string;
  subfolders: boolean;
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

async function syncFolder(
  space: string,
  sourceId: string,
  dir: FileSystemDirectoryHandle,
  subfolders: boolean,
  onProgress: (m: string) => void,
  signal: AbortSignal,
): Promise<SyncResult> {
  const res: SyncResult = { added: 0, updated: 0, failed: [], removed: 0, unchanged: 0 };
  onProgress(`Reading ${dir.name}…`);
  const { files, truncated } = await listFolder(dir, signal);
  const paths = [...files.keys()];
  const imagePaths = paths.filter((p) => ext(p) in IMAGE_TYPES);
  let notes = paths.filter((p) => NOTE_EXT.test(p) && (subfolders || !p.includes('/'))).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  if (notes.length > MAX_NOTES) {
    res.failed.push(`Only the first ${MAX_NOTES} of ${notes.length} notes were read. Pick a smaller folder (just this class’s notes) in Settings.`);
    notes = notes.slice(0, MAX_NOTES);
  }

  const all = await listUnits(space);
  const mine = all.filter((m) => m.source === sourceId);
  const byKey = new Map(mine.filter((m) => m.origin).map((m) => [m.origin!.key, m]));
  const labels = new Set(all.map((m) => m.unit));
  const seen = new Set<string>();

  for (const [i, path] of notes.entries()) {
    if (signal.aborted) break;
    try {
      const file = await files.get(path)!.getFile();
      if (file.size > MAX_NOTE_BYTES) throw new Error('too large to be a note (over 5 MB)');
      const text = await file.text();
      if (!text.trim()) continue; // empty notes (e.g. a fresh "Untitled.md") are skipped
      seen.add(path);
      // The pictures it uses, so editing or replacing one counts as a change too.
      const images = new Map<string, File>();
      for (const src of markdownImageRefs(text)) {
        if (/^[a-z]+:/i.test(src)) continue;
        const p = resolveImagePath(path, src, imagePaths);
        const img = p ? await files.get(p)!.getFile() : null;
        if (img && img.size <= MAX_IMAGE_BYTES) images.set(src, img);
      }
      const version = [`${file.lastModified}:${file.size}`, ...[...images.values()].map((f) => `${f.name}:${f.lastModified}:${f.size}`)].join('|');
      const old = byKey.get(path);
      if (old && old.origin!.version === version) {
        res.unchanged!++;
        continue;
      }
      const label = old?.unit ?? uniqueLabel(noteLabel(path), labels);
      labels.add(label);
      const unit = await markdownToUnit(text, label, space, async (src) => {
        const f = images.get(src);
        return f ? new Blob([await f.arrayBuffer()], { type: IMAGE_TYPES[ext(f.name)] }) : null;
      });
      if (old) await deleteAssets(unitAssets(await loadUnit(space, old.unit)));
      const meta: UnitMeta = { space, unit: label, title: unit.title, source: sourceId, order: i, fetchedAt: new Date().toISOString(), origin: { key: path, version } };
      const section: Section = { space, source: sourceId, unit: label, title: unit.title, zyBook: null, chapter: 0, section: 0, subject: null, blocks: unit.blocks };
      await saveSectionUnit(meta, section);
      if (old) res.updated++;
      else res.added++;
      onProgress(`${old ? '↻' : '✓'} ${path}`);
    } catch (e) {
      res.failed.push(`${path}: ${message(e)}`);
      if (byKey.has(path)) seen.add(path); // keep what was there before
    }
  }

  // Notes whose file was deleted, moved out or emptied. Only after a complete read.
  if (!signal.aborted && !truncated) {
    for (const m of mine) {
      if (m.origin && seen.has(m.origin.key)) continue;
      await deleteAssets(unitAssets(await loadUnit(space, m.unit)));
      await deleteUnit(space, m.unit);
      res.removed!++;
      onProgress(`− ${m.origin?.key ?? m.unit} (no longer in the folder)`);
    }
  }
  if (!notes.length) res.message = `No markdown (.md) notes found in ${dir.name}${subfolders ? '' : ' (subfolders are off in Settings)'}.`;
  return res;
}

export const folderAdapter: SourceAdapter<FolderConfig> = {
  kind: 'markdown',
  label: 'Folder of markdown files',
  description: 'Notes as .md files in a folder on your computer (e.g. an Obsidian vault). Edited notes are picked up on every sync.',
  status: 'auto',
  choosable: true,
  defaults: () => ({ handleId: newId('folder'), folderName: '', subfolders: true }),
  summary: (c) => (c.folderName ? `${c.folderName}${c.subfolders === false ? ' (top level only)' : ''}` : c.folder ? `${c.folder} · choose the folder in Settings` : 'no folder chosen yet'),

  form(config, onChange) {
    let c: FolderConfig = { ...config, subfolders: config.subfolders !== false, handleId: config.handleId || newId('folder'), folderName: config.folderName ?? '' };
    const name = h('strong', { class: 'src-folder__name' }, c.folderName || 'No folder chosen yet');
    const status = h('p', { class: 'status', role: 'status' });
    const pick = h('button', { type: 'button', class: 'secondary' }, c.folderName ? 'Choose a different folder…' : 'Choose folder…') as HTMLButtonElement;
    const sub = h('input', { type: 'checkbox' }) as HTMLInputElement;
    sub.checked = c.subfolders !== false;
    sub.addEventListener('change', () => {
      c = { ...c, subfolders: sub.checked };
      onChange(c);
    });
    pick.addEventListener('click', async () => {
      try {
        const dir = await pickFolder();
        if (!dir) return;
        await saveFolderHandle(c.handleId, dir);
        c = { ...c, folderName: dir.name };
        onChange(c);
        name.textContent = dir.name;
        pick.textContent = 'Choose a different folder…';
        status.textContent = `Pluset will read the notes in “${dir.name}” when it syncs. It never changes or uploads them.`;
        status.dataset.tone = 'ok';
      } catch (e) {
        status.textContent = message(e);
        status.dataset.tone = 'error';
      }
    });
    return h(
      'div',
      { class: 'src-form' },
      h('p', { class: 'hint' }, 'Pick the folder that holds this class’s notes (an Obsidian vault, or a folder inside one). Pictures the notes use are brought in too, wherever they are in the folder.'),
      h('div', { class: 'src-folder' }, name, pick),
      status,
      h('label', { class: 'check' }, sub, ' Include notes in subfolders'),
      c.folder && !c.folderName ? h('p', { class: 'hint' }, `You entered ${c.folder} before. Choose that folder above.`) : '',
      h('p', { class: 'hint' }, 'After Chrome restarts it may ask once more to let Pluset view the folder. Choose “Allow on every visit” so new and edited notes come in on their own when you open the class.'),
    );
  },

  async sync({ space, source, onProgress, signal }) {
    const c = source.config;
    const dir = c.handleId ? await getFolderHandle(c.handleId) : null;
    if (!dir) return { added: 0, updated: 0, failed: [], message: 'Choose the notes folder in this source’s Settings first.' };
    if (!(await folderAccess(dir, true))) return { added: 0, updated: 0, failed: [], message: `Pluset needs permission to view “${dir.name}”. Click Sync and choose Allow.` };
    try {
      return await syncFolder(space.id, source.id, dir, c.subfolders !== false, onProgress, signal);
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
