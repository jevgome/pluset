// The extension's app page: Pluset's main screen (shell.ts) with everything the browser can do:
// syncing sources, adding files, AI, and Ask.

import 'katex/dist/katex.min.css';
import './styles.css';
// Storage first: everything below keeps its data in the vault through it.
import '../core/extensionStore';

import { startAsk } from '../ask/chromeBackend';
import { ensureMigrated } from '../core/migrate';
import { adapterFor, choosableAdapters } from '../sources';
import { openAddFiles } from './addFilesPanel';
import { aiFeature } from './aiFeature';
import { gradesFeature } from './gradesPanel';
import { removeSource } from './classes';
import { sourceWizards } from './classWizard';
import type { SyncedNotice } from '../offscreen/sync';
import { mountShell } from './shell';
import { ensureVault } from './vaultSetup';
import { watchDevBuild } from '../devReload';

const root = document.getElementById('app');
if (!root) throw new Error('Missing #app');

const shell = mountShell(root, {
  sources: {
    adapterFor,
    ...sourceWizards(choosableAdapters),
    openAddFiles,
    removeSource: (space, id) => removeSource(space, id, (src) => adapterFor(src.kind).forget?.(src.config as never)),
  },
  ai: aiFeature,
  grades: gradesFeature,
  unavailable: '',
  prompt: async (message, value) => prompt(message, value),
  confirm: async (message) => confirm(message),
  async beforeStart(viewer) {
    try {
      await ensureMigrated();
    } catch (e) {
      throw new Error(`Couldn’t update your saved data: ${e instanceof Error ? e.message : String(e)}`);
    }
    await ensureVault(viewer);
  },
});

// A background sync (new HuskyCT slides) changed a class: show it.
chrome.runtime.onMessage.addListener((msg: SyncedNotice) => {
  if (msg?.type === 'pluset:synced') void shell.refresh();
  return false;
});

watchDevBuild();

startAsk({ tabId: async () => (await chrome.tabs.getCurrent())?.id });
