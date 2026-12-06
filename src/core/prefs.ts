// Settings for this computer only (the class open now, the summary detail level...): never in the
// vault, which syncs. The extension keeps them in chrome.storage.local, the Obsidian plugin in
// Obsidian's per-device storage. Set once at startup with usePrefs.

export interface Prefs {
  get<T>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown): Promise<void>;
  remove(key: string): Promise<void>;
  /** Calls `onChange` when `key` changes here (or in another of the app's windows). */
  watch(key: string, onChange: (value: unknown, old: unknown) => void): void;
}

/** Calls watchers of a Prefs kept in this window (set/remove report their changes). */
export function prefWatchers() {
  const watchers = new Map<string, Set<(value: unknown, old: unknown) => void>>();
  return {
    watch(key: string, onChange: (value: unknown, old: unknown) => void) {
      if (!watchers.has(key)) watchers.set(key, new Set());
      watchers.get(key)!.add(onChange);
    },
    changed(key: string, value: unknown, old: unknown) {
      for (const w of watchers.get(key) ?? []) w(value, old);
    },
  };
}

/** The extension's: chrome.storage.local. */
export const chromePrefs: Prefs = {
  async get<T>(key: string) {
    return (await chrome.storage.local.get(key))[key] as T | undefined;
  },
  set: (key, value) => chrome.storage.local.set({ [key]: value }),
  remove: (key) => chrome.storage.local.remove(key),
  watch(key, onChange) {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && key in changes) onChange(changes[key]!.newValue, changes[key]!.oldValue);
    });
  },
};

/** Kept in memory: for tests. */
export function memoryPrefs(): Prefs {
  const m = new Map<string, unknown>();
  const w = prefWatchers();
  return {
    async get<T>(key: string) {
      return m.get(key) as T | undefined;
    },
    async set(key, value) {
      const old = m.get(key);
      m.set(key, value);
      w.changed(key, value, old);
    },
    async remove(key) {
      const old = m.get(key);
      m.delete(key);
      w.changed(key, undefined, old);
    },
    watch: w.watch,
  };
}

let current: Prefs | null = null;

export function usePrefs(p: Prefs): void {
  current = p;
}

export function prefs(): Prefs {
  if (current) return current;
  // The extension's pages and scripts that don't set it up (content scripts on zyBooks, the
  // offscreen page) use chrome.storage.local, like the rest of the extension.
  if (typeof chrome !== 'undefined' && chrome.storage?.local) return chromePrefs;
  throw new Error('Pluset’s settings aren’t set up yet.');
}
