// The plugin's DataStore: Pluset's folder in this vault, through Obsidian's file adapter. The
// adapter works the same on desktop and mobile, so this also suits plugins that run on a phone.

import { normalizePath, type DataAdapter } from 'obsidian';
import { toBytes, type DataStore, type DirEntry } from '../src/core/dataStore';

/** The folder in the vault that holds Pluset's data (helper/vault.mjs uses the same name). */
export const DATA_DIR = 'Pluset';

const nameOf = (path: string) => path.slice(path.lastIndexOf('/') + 1);

export function adapterStore(adapter: DataAdapter, root = DATA_DIR): DataStore {
  const full = (path: string) => normalizePath(path ? `${root}/${path}` : root);

  async function list(dir: string): Promise<DirEntry[]> {
    const at = full(dir);
    if (!(await adapter.exists(at))) return [];
    const { files, folders } = await adapter.list(at);
    return [...folders.map((p) => ({ name: nameOf(p), dir: true })), ...files.map((p) => ({ name: nameOf(p), dir: false }))]
      .filter((e) => !e.name.startsWith('.'))
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  }

  async function read(path: string): Promise<Uint8Array | null> {
    try {
      return new Uint8Array(await adapter.readBinary(full(path)));
    } catch {
      return null; // missing (or a folder)
    }
  }

  return {
    read,
    async write(path, data) {
      const at = full(path);
      const parent = at.slice(0, at.lastIndexOf('/'));
      if (parent && !(await adapter.exists(parent))) await adapter.mkdir(parent);
      const bytes = toBytes(data);
      await adapter.writeBinary(at, bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
    },
    async remove(path) {
      if (!path) throw new Error('Won’t remove all of Pluset’s data at once.');
      const at = full(path);
      const stat = await adapter.stat(at);
      if (!stat) return;
      if (stat.type === 'folder') await adapter.rmdir(at, true);
      else await adapter.remove(at);
    },
    list,
    async readJsonDir(dir) {
      const names = (await list(dir)).filter((e) => !e.dir && e.name.endsWith('.json')).map((e) => e.name);
      const decoder = new TextDecoder();
      const readOne = async (name: string) => {
        const bytes = await read(dir ? `${dir}/${name}` : name);
        if (!bytes) return null;
        try {
          return { name, data: JSON.parse(decoder.decode(bytes)) as unknown };
        } catch {
          return null; // half-synced or hand-edited
        }
      };
      return (await Promise.all(names.map(readOne))).filter((x): x is { name: string; data: unknown } => x !== null);
    },
  };
}
