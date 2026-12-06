// The DataStore in use (dataStore.ts): set once at startup by whoever hosts Pluset. The extension
// uses the vault through the helper (extensionStore.ts); the Obsidian plugin uses the vault directly.

import type { DataStore } from './dataStore';

let current: DataStore | null = null;

export function useDataStore(store: DataStore): void {
  current = store;
}

export function dataStore(): DataStore {
  if (!current) throw new Error('Pluset’s storage isn’t set up yet.');
  return current;
}

/** Runs `fn` after the previous call on the same chain finished, so read-modify-write updates of one file don't overwrite each other. */
export function serializer(): <T>(fn: () => Promise<T>) => Promise<T> {
  let chain: Promise<unknown> = Promise.resolve();
  return (fn) => {
    const next = chain.then(fn);
    chain = next.catch(() => {});
    return next;
  };
}
