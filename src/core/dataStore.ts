// Where Pluset's data lives: <vault>/Pluset/ in your Obsidian vault. Code that keeps data goes
// through a DataStore so it runs unchanged in the Obsidian plugin (which reads the vault directly)
// and in the browser extension (which goes through the helper: helperStore.ts).
//
// Paths are relative to the data folder, "/"-separated, built with layout.ts. The data is plain
// JSON and image files, one file per thing that changes on its own (a unit, a class's progress...),
// so sync tools copy small files and two devices rarely touch the same one.

export interface DirEntry {
  name: string;
  dir: boolean;
}

export interface DataStore {
  /** A file's bytes, or null if there's none. */
  read(path: string): Promise<Uint8Array | null>;
  /** Writes a whole file, making folders as needed. */
  write(path: string, data: Uint8Array | string): Promise<void>;
  /** Removes a file, or a folder with everything in it. Missing is fine. */
  remove(path: string): Promise<void>;
  /** A folder's entries, sorted by name; [] if it doesn't exist. */
  list(dir: string): Promise<DirEntry[]>;
  /** Every .json file in a folder, parsed (ones that don't parse are left out). */
  readJsonDir(dir: string): Promise<{ name: string; data: unknown }[]>;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export const toBytes = (data: Uint8Array | string) => (typeof data === 'string' ? encoder.encode(data) : data);

/** A JSON file, parsed; null if it's missing or doesn't parse (e.g. half-synced). */
export async function readJson<T>(store: DataStore, path: string): Promise<T | null> {
  const bytes = await store.read(path);
  if (!bytes) return null;
  try {
    return JSON.parse(decoder.decode(bytes)) as T;
  } catch {
    return null;
  }
}

/** Writes a JSON file, indented so it reads well (and diffs well, for anyone keeping the vault in git). */
export const writeJson = (store: DataStore, path: string, value: unknown) => store.write(path, `${JSON.stringify(value, null, 1)}\n`);

/** readJsonDir built from list and read, for stores where files are close at hand. */
export async function readJsonDirVia(store: Pick<DataStore, 'list' | 'read'>, dir: string): Promise<{ name: string; data: unknown }[]> {
  const out: { name: string; data: unknown }[] = [];
  for (const e of await store.list(dir)) {
    if (e.dir || !e.name.endsWith('.json')) continue;
    const data = await readJson(store as DataStore, dir ? `${dir}/${e.name}` : e.name);
    if (data !== null) out.push({ name: e.name, data });
  }
  return out;
}

/** A DataStore kept in memory: for tests. */
export function memoryStore(): DataStore & { files: Map<string, Uint8Array> } {
  const files = new Map<string, Uint8Array>();
  const under = (dir: string) => (dir ? `${dir}/` : '');
  const store = {
    files,
    async read(path: string) {
      return files.get(path) ?? null;
    },
    async write(path: string, data: Uint8Array | string) {
      files.set(path, toBytes(data));
    },
    async remove(path: string) {
      for (const k of [...files.keys()]) if (k === path || k.startsWith(`${path}/`)) files.delete(k);
    },
    async list(dir: string) {
      const seen = new Map<string, boolean>();
      for (const k of files.keys()) {
        if (!k.startsWith(under(dir))) continue;
        const [name, ...rest] = k.slice(under(dir).length).split('/');
        seen.set(name!, (seen.get(name!) ?? false) || rest.length > 0);
      }
      return [...seen].map(([name, dir]) => ({ name, dir })).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    },
    readJsonDir: (dir: string) => readJsonDirVia(store, dir),
  };
  return store;
}
