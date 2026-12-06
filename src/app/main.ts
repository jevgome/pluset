// The extension's app page: Pluset's main screen (shell.ts) with everything the browser can do:
// syncing sources, adding files, AI, and Ask.

import 'katex/dist/katex.min.css';
import './styles.css';
// Storage first: everything below keeps its data in the vault through it.
import '../core/extensionStore';

import { aiEnabled, watchAiEnabled } from '../ai/enabled';
import { listAiProblems } from '../ai/store';
import { startAsk } from '../ask/overlay';
import { ensureMigrated } from '../core/migrate';
import { adapterFor } from '../sources';
import { openAddFiles } from './addFilesPanel';
import { runGeneration } from './aiGenerate';
import { aiSectionPanel } from './aiSectionPanel';
import { mountAiSettings } from './aiSettingsPanel';
import { mountCheatSheet } from './cheatSheetPanel';
import { removeSource } from './classes';
import { openAddSource, openClassWizard, openEditSource } from './classWizard';
import { mountShell } from './shell';
import { runSummaries } from './summaryPanel';
import { ensureVault } from './vaultSetup';

const root = document.getElementById('app');
if (!root) throw new Error('Missing #app');

mountShell(root, {
  sources: {
    adapterFor,
    openClassWizard,
    openAddSource,
    openEditSource,
    openAddFiles,
    removeSource: (space, id) => removeSource(space, id, (src) => adapterFor(src.kind).forget?.(src.config as never)),
  },
  ai: {
    mountSettings: mountAiSettings,
    enabled: aiEnabled,
    watchEnabled: watchAiEnabled,
    listProblems: (space) => listAiProblems(space),
    sectionPanel: aiSectionPanel,
    runGeneration,
    runSummaries,
    mountCheatSheet,
  },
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

startAsk({ tabId: async () => (await chrome.tabs.getCurrent())?.id });
