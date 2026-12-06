// Markdown folder source in the extension: notes as .md files in a folder on this computer (an
// Obsidian vault, a Git repo of notes, ...). The student picks the folder once with Chrome's
// read-only folder access, and usually the class's index note: only the notes it links to belong
// to the class (see indexNote.ts). Each Sync reads them again, brings in new and edited notes
// with the pictures they use, and drops notes no longer linked or whose file is gone. Nothing is
// uploaded; the files are only read. How syncing works is in folderSync.ts.

import { h } from '../app/dom';
import { deleteFolderHandle, folderAccess, getFolderHandle, pickFolder, saveFolderHandle } from '../core/folderHandles';
import { newId } from '../core/spaces';
import { folderForm, folderSummary, MAX_ENTRIES, message, SKIP_DIR, syncFolder, type FolderConfig, type FolderHost } from './folderSync';
import type { SourceAdapter } from './types';

export { joinPath, resolveImagePath, type FolderConfig } from './folderSync';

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

/** Choosing the folder with Chrome's folder picker. */
const chromeFolder: FolderHost = {
  intro: 'Pick the folder with your notes (your Obsidian vault is fine), then the note that links to this class’s notes. Only those notes, and the pictures they use, are read.',
  footer: 'After Chrome restarts it may ask once more to let Pluset view the folder. Choose “Allow on every visit” so new and edited notes come in on their own when you open the class.',
  picker(c, chosen) {
    const name = h('strong', { class: 'src-folder__name' }, c.folderName || 'No folder chosen yet');
    const status = h('p', { class: 'status', role: 'status' });
    const say = (text: string, tone: 'ok' | 'error' | 'info' = 'info') => {
      status.textContent = text;
      status.dataset.tone = tone;
    };
    const pick = h('button', { type: 'button', class: 'secondary' }, c.folderName ? 'Choose a different folder…' : 'Choose folder…') as HTMLButtonElement;
    pick.addEventListener('click', async () => {
      try {
        const dir = await pickFolder();
        if (!dir) return;
        await saveFolderHandle(c.handleId, dir);
        name.textContent = dir.name;
        pick.textContent = 'Choose a different folder…';
        say(`Pluset only reads “${dir.name}”. It never changes or uploads your notes.`, 'ok');
        chosen({ folderName: dir.name });
      } catch (e) {
        say(message(e), 'error');
      }
    });
    return h(
      'div',
      {},
      h('div', { class: 'src-folder' }, name, pick),
      status,
      c.folder && !c.folderName ? h('p', { class: 'hint' }, `You entered ${c.folder} before. Choose that folder above.`) : '',
    );
  },
  async files(c, ask) {
    const dir = await getFolderHandle(c.handleId).catch(() => null);
    if (!dir) return null;
    if (!(await folderAccess(dir, ask))) return { blocked: 'Click “Show my notes” to let Pluset list the notes in the folder.' };
    return (await listFolder(dir)).files;
  },
};

export const folderAdapter: SourceAdapter<FolderConfig> = {
  kind: 'markdown',
  label: 'Folder of markdown files',
  description: 'Notes as .md files on your computer (e.g. an Obsidian vault): the ones linked from the class’s index note. Edited notes are picked up on every sync.',
  status: 'auto',
  choosable: true,
  defaults: () => ({ handleId: newId('folder'), folderName: '', subfolders: true, scope: 'index', indexNote: '', sections: [] }),
  summary: folderSummary,
  form: (config, onChange) => folderForm(chromeFolder, config, onChange),
  async sync({ space, source, onProgress, signal }) {
    const c = source.config;
    const dir = c.handleId ? await getFolderHandle(c.handleId) : null;
    if (!dir) return { added: 0, updated: 0, failed: [], message: 'Choose the notes folder in this source’s Settings first.' };
    if (!(await folderAccess(dir, true))) return { added: 0, updated: 0, failed: [], message: `Pluset needs permission to view “${dir.name}”. Click Sync and choose Allow.` };
    try {
      return await syncFolder(space.id, source.id, c, async () => {
        onProgress(`Reading ${dir.name}…`);
        return { name: dir.name, ...(await listFolder(dir, signal)) };
      }, onProgress, signal);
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
