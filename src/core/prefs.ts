// Settings for this computer only (the class open now, the summary detail level...): never in the
// vault, which syncs. The extension keeps them in chrome.storage.local, the Obsidian plugin in
// Obsidian's per-device storage. Set once at startup with usePrefs.

export interface Prefs {
  get<T>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown): Promise<void>;
  remove(key: string): Promise<void>;
}

/** The extension's: chrome.storage.local. */
export const chromePrefs: Prefs = {
  async get<T>(key: string) {
    return (await chrome.storage.local.get(key))[key] as T | undefined;
  },
  set: (key, value) => chrome.storage.local.set({ [key]: value }),
  remove: (key) => chrome.storage.local.remove(key),
};

/** Kept in memory: for tests. */
export function memoryPrefs(): Prefs {
  const m = new Map<string, unknown>();
  return {
    async get<T>(key: string) {
      return m.get(key) as T | undefined;
    },
    async set(key, value) {
      m.set(key, value);
    },
    async remove(key) {
      m.delete(key);
    },
  };
}

let current: Prefs | null = null;

export function usePrefs(p: Prefs): void {
  current = p;
}

export function prefs(): Prefs {
  if (!current) throw new Error('Pluset’s settings aren’t set up yet.');
  return current;
}
