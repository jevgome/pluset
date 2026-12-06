// Classes ("spaces"): each has its own sources, units, generated problems,
// summaries, cheat sheets and practice history, all in its folder in the vault
// (classes/<id>/, see layout.ts).

import { readJson, writeJson } from './dataStore';
import { paths } from './layout';
import { dataStore, serializer } from './store';

export interface SourceConfig<C = Record<string, unknown>> {
  id: string;
  /** Adapter kind: 'zybooks', 'files', 'custom', 'onenote', 'markdown', 'huskyct', ... */
  kind: string;
  name: string;
  config: C;
  lastSync: string | null;
}

export interface Space {
  id: string;
  name: string;
  createdAt: string;
  sources: SourceConfig[];
}

export async function listSpaces(): Promise<Space[]> {
  const store = dataStore();
  const dirs = (await store.list(paths.classes)).filter((e) => e.dir);
  const found = await Promise.all(dirs.map((d) => readJson<Space>(store, `${paths.classes}/${d.name}/class.json`)));
  return found
    .filter((s): s is Space => typeof s?.id === 'string' && typeof s.name === 'string' && Array.isArray(s.sources))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
}

export async function getSpace(id: string): Promise<Space | null> {
  const s = await readJson<Space>(dataStore(), paths.classFile(id));
  return s?.id === id ? s : null;
}

const serialized = serializer();

export const newId = (prefix: string) => `${prefix}-${crypto.randomUUID().slice(0, 8)}`;

export const saveSpace = (space: Space) =>
  serialized(async () => {
    await writeJson(dataStore(), paths.classFile(space.id), space);
    return space;
  });

/** Applies `fn` to the stored class (if it exists) and saves it. */
export const updateSpace = (id: string, fn: (s: Space) => Space) =>
  serialized(async () => {
    const s = await getSpace(id);
    if (!s) return null;
    const next = fn(s);
    await writeJson(dataStore(), paths.classFile(id), next);
    return next;
  });

/** Removes the class's file; its data goes with deleteClass (app/classes.ts), which ends by removing the folder. */
export const removeSpace = (id: string) => serialized(() => dataStore().remove(paths.classDir(id)));

/* ---------- The class open now: a setting of this computer, not part of the vault ---------- */

const CURRENT_KEY = 'space:current';

export async function getCurrentSpaceId(): Promise<string | null> {
  const got = await chrome.storage.local.get(CURRENT_KEY);
  const id = (got[CURRENT_KEY] as string | undefined) ?? null;
  const spaces = await listSpaces();
  return spaces.some((s) => s.id === id) ? id : (spaces[0]?.id ?? null);
}

export const setCurrentSpaceId = (id: string | null) => (id ? chrome.storage.local.set({ [CURRENT_KEY]: id }) : chrome.storage.local.remove(CURRENT_KEY));
