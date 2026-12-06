// The markdown-folder source in Obsidian: the notes are a folder of this vault (or all of it), read
// straight from the vault, with no folder picking or permission prompts. The same source works in
// the extension when it's given the same folder there (the index note's path is relative to it).

import { TFolder, type App, type TFile } from 'obsidian';
import { h } from '../src/app/dom';
import { newId } from '../src/core/spaces';
import { folderForm, folderSummary, SKIP_DIR, syncFolder, type FileRef, type FolderConfig, type FolderHost } from '../src/sources/folderSync';
import type { SourceAdapter } from '../src/sources/types';

/**
 * The vault folder a source reads ('' = the whole vault), or null if none is chosen or it's gone.
 * A source set up in the extension names only its folder: the vault itself, or a folder of it.
 */
export function sourceFolder(app: App, c: FolderConfig): string | null {
  if (c.vaultFolder !== undefined) {
    if (!c.vaultFolder) return '';
    return app.vault.getAbstractFileByPath(c.vaultFolder) instanceof TFolder ? c.vaultFolder : null;
  }
  if (!c.folderName) return null;
  if (c.folderName === app.vault.getName()) return '';
  const named = app.vault
    .getAllLoadedFiles()
    .filter((f): f is TFolder => f instanceof TFolder && f.name === c.folderName)
    .sort((a, b) => a.path.length - b.path.length);
  return named[0]?.path ?? null;
}

/** The files in a vault folder by path inside it, leaving out Pluset's own folder and hidden ones. */
export function folderFiles(app: App, folder: string, dataDir: string): Map<string, FileRef> {
  const prefix = folder ? `${folder}/` : '';
  const files = new Map<string, FileRef>();
  for (const f of app.vault.getFiles()) {
    if (!f.path.startsWith(prefix) || f.path === dataDir || f.path.startsWith(`${dataDir}/`)) continue;
    const rel = f.path.slice(prefix.length);
    if (rel.split('/').slice(0, -1).some((seg) => SKIP_DIR.test(seg))) continue;
    files.set(rel, fileRef(app, f));
  }
  return files;
}

const fileRef = (app: App, f: TFile): FileRef => ({
  getFile: async () => new File([await app.vault.readBinary(f)], f.name, { lastModified: f.stat.mtime }),
});

function vaultHost(app: App, dataDir: string): FolderHost {
  const vaultName = app.vault.getName();
  return {
    intro: 'Pick the folder of this vault with your notes (or the whole vault), then the note that links to this class’s notes. Only those notes, and the pictures and files they use, are read; nothing is changed.',
    footer: 'New and edited notes come in on their own a few seconds after you change them.',
    picker(c, chosen) {
      const current = sourceFolder(app, c);
      const folders = app.vault
        .getAllLoadedFiles()
        .filter((f): f is TFolder => f instanceof TFolder && !f.isRoot() && f.path !== dataDir && !f.path.startsWith(`${dataDir}/`))
        .map((f) => f.path)
        .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
      const select = h(
        'select',
        { 'aria-label': 'Notes folder' },
        h('option', { value: '' }, `The whole vault (${vaultName})`),
        ...folders.map((p) => h('option', { value: p }, p)),
      ) as HTMLSelectElement;
      select.value = current ?? '';
      select.addEventListener('change', () => chosen({ vaultFolder: select.value, folderName: select.value ? select.value.split('/').pop()! : vaultName }));
      // A source from the extension whose folder isn't found here: say so, and save the shown choice.
      const missing = current === null && c.folderName ? h('p', { class: 'status', 'data-tone': 'error' }, `There’s no folder called “${c.folderName}” in this vault. Choose the notes folder.`) : '';
      if (current === null) queueMicrotask(() => chosen({ vaultFolder: select.value, folderName: select.value ? select.value.split('/').pop()! : vaultName }));
      return h('div', {}, h('label', { class: 'field' }, h('span', {}, 'Notes folder'), select), missing);
    },
    async files(c) {
      const folder = sourceFolder(app, c);
      return folder === null ? null : folderFiles(app, folder, dataDir);
    },
  };
}

/** The markdown-folder source, reading this vault. `dataDir`: Pluset's own folder, never read as notes. */
export function vaultFolderAdapter(app: App, dataDir: string): SourceAdapter<FolderConfig> {
  const host = vaultHost(app, dataDir);
  return {
    kind: 'markdown',
    label: 'Notes in this vault',
    description: 'Markdown notes in this Obsidian vault: the ones linked from the class’s index note. New and edited notes come in on their own.',
    status: 'auto',
    choosable: true,
    defaults: () => ({ handleId: newId('folder'), folderName: app.vault.getName(), vaultFolder: '', subfolders: true, scope: 'index', indexNote: '', sections: [] }),
    summary: folderSummary,
    form: (config, onChange) => folderForm(host, config, onChange),
    async sync({ space, source, onProgress, signal }) {
      const c = source.config;
      const folder = sourceFolder(app, c);
      if (folder === null) {
        const why = c.vaultFolder || c.folderName ? `There’s no folder “${c.vaultFolder || c.folderName}” in this vault any more.` : 'No notes folder is chosen yet.';
        return { added: 0, updated: 0, failed: [], message: `${why} Choose it in this source’s Settings.`, needsSetup: true };
      }
      const name = folder || app.vault.getName();
      return syncFolder(space.id, source.id, c, async () => ({ name, files: folderFiles(app, folder, dataDir), truncated: false }), onProgress, signal);
    },
    async canSyncQuietly(c) {
      return sourceFolder(app, c) !== null;
    },
  };
}
