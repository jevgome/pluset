// One-time move of everything Pluset kept in the browser (chrome.storage and the images in
// IndexedDB) into Pluset's folder in the Obsidian vault. The browser's copy is left as it was, so
// nothing is lost if something goes wrong; it's just no longer used.

import type { StoredAiProblem } from '../ai/store';
import type { StoredCheatSheet } from '../ai/cheatSheet';
import type { StoredSummary } from '../ai/summary';
import { writeJson, type DataStore } from './dataStore';
import { paths } from './layout';
import { ensureMigrated, indexKey, unitStorageKey } from './migrate';
import type { Space } from './spaces';
import type { UnitContent, UnitMeta } from './storage';

/** Set in chrome.storage once the move is done: when, and to which vault. */
export const MOVED_KEY = 'vault:moved';

export interface MoveProgress {
  done: number;
  total: number;
  what: string;
}

type OldUnit = { meta: UnitMeta } & UnitContent;

/**
 * Writes `data` (all of chrome.storage, in the class layout) and `assets` (IndexedDB's images, by
 * "<class>/<file>" ID) into `store`. Returns how many files were written.
 */
export async function moveToStore(
  data: Record<string, unknown>,
  assets: (space: string) => AsyncIterable<[file: string, bytes: Uint8Array]>,
  store: DataStore,
  onProgress: (p: MoveProgress) => void = () => {},
): Promise<number> {
  const spaces = ((data.spaces ?? []) as Space[]).filter((s) => typeof s?.id === 'string');
  let written = 0;
  const write = async (path: string, value: unknown) => {
    await writeJson(store, path, value);
    written++;
  };

  for (const [i, space] of spaces.entries()) {
    const id = space.id;
    const report = (what: string) => onProgress({ done: i, total: spaces.length, what: `${space.name}: ${what}` });

    report('units');
    for (const meta of (data[indexKey(id)] ?? []) as UnitMeta[]) {
      const old = data[unitStorageKey(id, meta.unit)] as OldUnit | undefined;
      if (!old) continue;
      const content: UnitContent = old.format === 'zybooks' ? { format: 'zybooks', raw: old.raw } : { format: 'section', section: old.section };
      await write(paths.unitContent(id, meta.unit), content);
      await write(paths.unitMeta(id, meta.unit), { ...old.meta, space: id });
    }

    report('images');
    for await (const [file, bytes] of assets(id)) {
      await store.write(paths.asset(id, file), bytes);
      written++;
    }

    report('practice history and generated material');
    const progress = data[`progress:${id}`];
    if (progress && typeof progress === 'object' && Object.keys(progress).length) await write(paths.progress(id), progress);

    const problems = (data[`ai:problems:${id}`] ?? {}) as Record<string, StoredAiProblem[]>;
    for (const [section, list] of Object.entries(problems)) if (Array.isArray(list) && list.length) await write(paths.problems(id, section), list);

    const summaries = (data[`ai:summaries:${id}`] ?? {}) as Record<string, StoredSummary>;
    const bySection = new Map<string, Record<string, StoredSummary>>();
    for (const [key, s] of Object.entries(summaries)) {
      const section = s?.summary?.section ?? key.replace(/@\d+$/, '');
      bySection.set(section, { ...(bySection.get(section) ?? {}), [key]: s });
    }
    for (const [section, all] of bySection) await write(paths.summaries(id, section), all);

    for (const sheet of ((data.cheatsheets ?? []) as StoredCheatSheet[]).filter((s) => s?.space === id)) await write(paths.cheatSheet(id, sheet.id), sheet);

    // The class file last: until it's there, the class doesn't show (so a move cut short is simply redone).
    await write(paths.classFile(id), space);
  }
  onProgress({ done: spaces.length, total: spaces.length, what: 'Done' });
  return written;
}

/** IndexedDB's stored images of one class, as [file name, bytes]. */
async function* indexedDbAssets(space: string): AsyncIterable<[string, Uint8Array]> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open('pluset-assets', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('assets');
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  try {
    const ids = await new Promise<IDBValidKey[]>((resolve, reject) => {
      const req = db.transaction('assets').objectStore('assets').getAllKeys(IDBKeyRange.bound(`${space}/`, `${space}/￿`));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    // One at a time: slides can be large, and they don't all need to be in memory at once.
    for (const id of ids) {
      const blob = await new Promise<Blob | undefined>((resolve, reject) => {
        const req = db.transaction('assets').objectStore('assets').get(id);
        req.onsuccess = () => resolve(req.result as Blob | undefined);
        req.onerror = () => reject(req.error);
      });
      if (blob) yield [String(id).slice(space.length + 1), new Uint8Array(await blob.arrayBuffer())];
    }
  } finally {
    db.close();
  }
}

/** Whether there's data in the browser that hasn't been moved to the vault yet. */
export async function hasDataToMove(): Promise<boolean> {
  await ensureMigrated();
  const got = await chrome.storage.local.get(['spaces', MOVED_KEY]);
  return !got[MOVED_KEY] && Array.isArray(got.spaces) && got.spaces.length > 0;
}

/** Moves the browser's data into the vault (once; later calls do nothing). */
export async function moveBrowserDataToVault(store: DataStore, vaultPath: string, onProgress?: (p: MoveProgress) => void): Promise<void> {
  const run = async () => {
    if (!(await hasDataToMove())) return;
    const data = await chrome.storage.local.get(null);
    await moveToStore(data, indexedDbAssets, store, onProgress);
    await chrome.storage.local.set({ [MOVED_KEY]: { at: new Date().toISOString(), vault: vaultPath } });
  };
  // The app may be open in two tabs: one moves, the other waits and then finds nothing to do.
  if (navigator.locks) await navigator.locks.request('pluset-vault-move', run);
  else await run();
}
