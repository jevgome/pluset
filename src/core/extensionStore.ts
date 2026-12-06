// The extension's storage: settings for this computer in chrome.storage, and Pluset's folder in the
// Obsidian vault through the helper. Imported for its effect by every extension context that keeps
// data (the app page and the service worker).

import { helperAccess, type HelperAccess } from '../ai/helperLink';
import { loadSettings } from '../ai/settings';
import { helperStore } from './helperStore';
import { chromePrefs, usePrefs } from './prefs';
import { useDataStore } from './store';

// Finding the helper means a message to the service worker (and reading AI settings, for a
// hand-started one), so remember where it is until a request to it fails.
let found: Promise<HelperAccess> | null = null;

async function access(): Promise<HelperAccess> {
  found ??= (async () => {
    const s = await loadSettings();
    return helperAccess({ helperUrl: s.helperUrl, token: s.apiKeys['claude-code'] });
  })();
  found.catch(() => (found = null));
  return found;
}

export const vaultStore = helperStore(access, async (...args) => {
  try {
    return await fetch(...args);
  } catch (e) {
    found = null; // the helper may have restarted somewhere else
    throw e;
  }
});

useDataStore(vaultStore);
usePrefs(chromePrefs);
