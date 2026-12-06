// Pluset in Obsidian: your classes, read from Pluset's folder in this vault (which the Pluset
// browser extension fills from zyBooks and HuskyCT, through its helper).

// The extension's styles, scoped to the view at build time (vite.obsidian.config.ts), with KaTeX's.
import 'katex/dist/katex.min.css';
import '../src/app/styles.css';

import { Plugin, type TAbstractFile } from 'obsidian';
import type { Prefs } from '../src/core/prefs';
import { usePrefs } from '../src/core/prefs';
import { useDataStore } from '../src/core/store';
import { usePyodideFiles } from './engineWorker';
import { adapterStore, DATA_DIR } from './vaultStore';
import { PlusetView, VIEW_TYPE } from './view';

export default class PlusetPlugin extends Plugin {
  private refreshSoon: number | null = null;
  private notesSoon: number | null = null;

  override async onload() {
    useDataStore(adapterStore(this.app.vault.adapter));
    usePrefs(this.devicePrefs());
    // Python for practice problems: Pyodide's files sit in the plugin's folder (plugin:install copies them).
    const dir = this.manifest.dir ?? `${this.app.vault.configDir}/plugins/${this.manifest.id}`;
    usePyodideFiles((name) => this.app.vault.adapter.readBinary(`${dir}/pyodide/${name}`));

    this.registerView(VIEW_TYPE, (leaf) => new PlusetView(leaf));
    this.addRibbonIcon('graduation-cap', 'Open Pluset', () => void this.openView());
    this.addCommand({ id: 'open', name: 'Open', callback: () => void this.openView() });

    // Pluset's files change when the extension syncs a source, or a sync tool brings another device's changes.
    // Other files are notes: a class whose notes are in the vault picks up the change.
    const changed = (file: TAbstractFile) => {
      if (file.path === DATA_DIR || file.path.startsWith(`${DATA_DIR}/`)) this.refreshViewsSoon();
      else if (!file.path.startsWith(`${this.app.vault.configDir}/`)) this.syncNotesSoon();
    };
    this.app.workspace.onLayoutReady(() => {
      this.registerEvent(this.app.vault.on('create', changed));
      this.registerEvent(this.app.vault.on('modify', changed));
      this.registerEvent(this.app.vault.on('delete', changed));
      this.registerEvent(this.app.vault.on('rename', (file, old) => (changed(file), changed({ path: old } as TAbstractFile))));
    });
  }

  override onunload() {
    if (this.refreshSoon !== null) window.clearTimeout(this.refreshSoon);
    if (this.notesSoon !== null) window.clearTimeout(this.notesSoon);
  }

  /** Settings for this device only, in Obsidian's per-device storage: never synced with the vault. */
  private devicePrefs(): Prefs {
    const k = (key: string) => `pluset:${key}`;
    return {
      get: async <T>(key: string) => (this.app.loadLocalStorage(k(key)) ?? undefined) as T | undefined,
      set: async (key, value) => this.app.saveLocalStorage(k(key), value),
      remove: async (key) => this.app.saveLocalStorage(k(key), null),
    };
  }

  private async openView() {
    const existing = this.app.workspace.getLeavesOfType(VIEW_TYPE)[0];
    const leaf = existing ?? this.app.workspace.getLeaf('tab');
    if (!existing) await leaf.setViewState({ type: VIEW_TYPE, active: true });
    await this.app.workspace.revealLeaf(leaf);
  }

  /** A sync writes many files: refresh once they've settled. */
  private refreshViewsSoon() {
    if (this.refreshSoon !== null) window.clearTimeout(this.refreshSoon);
    this.refreshSoon = window.setTimeout(() => {
      this.refreshSoon = null;
      for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE)) {
        if (leaf.view instanceof PlusetView) void leaf.view.refresh();
      }
    }, 500);
  }

  /** Obsidian saves a note every few seconds while typing: sync once the typing stops. */
  private syncNotesSoon() {
    if (this.notesSoon !== null) window.clearTimeout(this.notesSoon);
    this.notesSoon = window.setTimeout(() => {
      this.notesSoon = null;
      for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE)) {
        if (leaf.view instanceof PlusetView) void leaf.view.notesChanged();
      }
    }, 5000);
  }
}
