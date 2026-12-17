// Pluset in Obsidian, on a computer or a phone: your classes, read from Pluset's folder in this
// vault (which the Pluset browser extension fills from zyBooks and HuskyCT, through its helper).

// The extension's styles, scoped to the view at build time (vite.obsidian.config.ts), with KaTeX's.
import 'katex/dist/katex.min.css';
import '../src/app/styles.css';

import { Notice, Platform, Plugin, type TAbstractFile } from 'obsidian';
import { prefWatchers, usePrefs, type Prefs } from '../src/core/prefs';
import { useDataStore } from '../src/core/store';
import { SETTINGS_KEY } from '../src/ai/enabled';
import { startAskWith, type AskHandle } from '../src/ask/overlay';
import { obsidianAskBackend } from './ask';
import { usePyodideFiles } from './engineWorker';
import { syncDue } from '../src/sources/dueSync';
import { stopHelper } from './helperLink';
import { obsidianSources } from './sources';
import { adapterStore, DATA_DIR } from './vaultStore';
import { PlusetView, VIEW_TYPE } from './view';
import { DEV_BUILD } from '../src/devReload';

export default class PlusetPlugin extends Plugin {
  private refreshSoon: number | null = null;
  private notesSoon: number | null = null;
  private ask: AskHandle | null = null;
  private titleWatch: MutationObserver | null = null;
  private titleViewer: Element | null = null;
  private placeTitle: () => void = () => {};

  override async onload() {
    useDataStore(adapterStore(this.app.vault.adapter));
    const prefs = this.devicePrefs();
    usePrefs(prefs);
    // On a phone or tablet there's no helper for Claude Code: AI starts out on the Claude API there.
    if (!Platform.isDesktopApp && !(await prefs.get(SETTINGS_KEY))) await prefs.set(SETTINGS_KEY, { provider: 'anthropic' });
    // Python for practice problems: Pyodide's files sit in the plugin's folder (plugin:install copies them).
    const dir = this.manifest.dir ?? `${this.app.vault.configDir}/plugins/${this.manifest.id}`;
    usePyodideFiles((name) => this.app.vault.adapter.readBinary(`${dir}/pyodide/${name}`));
    this.reloadOnNewBuild(dir);

    this.registerView(VIEW_TYPE, (leaf) => new PlusetView(leaf, () => this.showAsk()));
    this.addRibbonIcon('graduation-cap', 'Open Pluset', () => void this.openView());
    this.addCommand({ id: 'open', name: 'Open', callback: () => void this.openView() });

    // Pluset's files change when the extension syncs a source, or a sync tool brings another device's changes.
    // Other files are notes: a class whose notes are in the vault picks up the change.
    const changed = (file: TAbstractFile) => {
      if (file.path === DATA_DIR || file.path.startsWith(`${DATA_DIR}/`)) this.refreshViewsSoon();
      else if (!file.path.startsWith(`${this.app.vault.configDir}/`)) this.syncNotesSoon();
    };
    // Ask about part of the screen: its button shows while Pluset is the tab in front; the command
    // (give it a hotkey in Settings → Hotkeys) works anywhere, notes included.
    this.addCommand({ id: 'ask', name: 'Ask about part of the screen', callback: () => this.ask?.select() });
    this.app.workspace.onLayoutReady(() => {
      this.ask = startAskWith(obsidianAskBackend(this.app), { files: false, minTop: obsidianTopBar });
      this.showAsk();
      this.registerEvent(this.app.workspace.on('active-leaf-change', () => this.showAsk()));
      this.registerEvent(this.app.workspace.on('layout-change', () => this.showAsk()));
      this.registerEvent(this.app.workspace.on('resize', () => this.placeTitle()));
      this.registerEvent(this.app.vault.on('create', changed));
      this.registerEvent(this.app.vault.on('modify', changed));
      this.registerEvent(this.app.vault.on('delete', changed));
      this.registerEvent(this.app.vault.on('rename', (file, old) => (changed(file), changed({ path: old } as TAbstractFile))));
      // HuskyCT and OneNote sync on their own, about hourly (a little after Obsidian starts, then every hour).
      if (Platform.isDesktopApp) {
        this.register(window.clearTimeout.bind(window, window.setTimeout(() => void this.syncDue(), 2 * 60_000)));
        this.registerInterval(window.setInterval(() => void this.syncDue(), 60 * 60_000));
      }
    });
  }

  /**
   * A build from scripts/dev-deploy.mjs: once plugin:install puts a newer one in the plugin's folder
   * (its dev-reload.json names it), turns Pluset off and on, which loads the new main.js.
   */
  private reloadOnNewBuild(dir: string) {
    if (!DEV_BUILD) return;
    let reloading = false;
    this.registerInterval(
      window.setInterval(async () => {
        if (reloading) return;
        const newest = await this.app.vault.adapter.read(`${dir}/dev-reload.json`).then((t) => (JSON.parse(t) as { id?: string }).id, () => null);
        if (!newest || newest === DEV_BUILD) return;
        reloading = true;
        const plugins = (this.app as unknown as { plugins: { disablePlugin(id: string): Promise<void>; enablePlugin(id: string): Promise<void> } }).plugins;
        await plugins.disablePlugin(this.manifest.id);
        await plugins.enablePlugin(this.manifest.id);
      }, 1500),
    );
  }

  private dueRunning = false;
  private loginNoticeShown = false;

  /** Syncs the HuskyCT courses and OneNote sections not synced lately (here or in the browser extension). */
  private async syncDue() {
    if (this.dueRunning) return;
    this.dueRunning = true;
    try {
      const res = await syncDue(obsidianSources(this.app, DATA_DIR).adapterFor, 50 * 60_000);
      // Once per session: the sources' settings have the button to sign in again.
      if (res.needsLogin.length && !this.loginNoticeShown) {
        this.loginNoticeShown = true;
        new Notice(`Pluset: sign in to HuskyCT again so new files keep coming in (${res.needsLogin.join(', ')}). Open the class’s HuskyCT source in Pluset’s settings.`, 15_000);
      }
    } catch (e) {
      console.warn('Pluset: background sync skipped:', e);
    } finally {
      this.dueRunning = false;
    }
  }

  override onunload() {
    if (this.refreshSoon !== null) window.clearTimeout(this.refreshSoon);
    if (this.notesSoon !== null) window.clearTimeout(this.notesSoon);
    stopHelper();
    this.titleWatch?.disconnect();
    this.ask?.dispose();
    this.ask = null;
  }

  /**
   * Shows the Ask button while a Pluset tab is in front. Checked again when a Pluset view opens:
   * Obsidian creates a tab's view only when it's first shown, after the tab became active.
   */
  private showAsk() {
    const view = this.app.workspace.getActiveViewOfType(PlusetView) ?? this.app.workspace.getMostRecentLeaf()?.view;
    const on = view instanceof PlusetView;
    this.ask?.showButton(on);
    this.watchTitle(on ? view.contentEl.querySelector('.viewer') : null);
  }

  /**
   * Keeps the Ask button at the top right of `viewer`, just under the open item's title, fixed on screen
   * while the page scrolls. Measured again only when another title appears or the tab changes size.
   */
  private watchTitle(viewer: Element | null) {
    if (viewer === this.titleViewer) return;
    this.titleWatch?.disconnect();
    this.titleWatch = null;
    this.titleViewer = viewer;
    let placed: Element | null = null;
    const place = (again = false) => {
      const heading = viewer?.querySelector('h1, h2');
      const title = heading ? (heading.closest('header') ?? heading) : null;
      if (title === placed && !again) return;
      placed = title;
      if (!viewer || !(title instanceof HTMLElement)) return this.ask?.placeButton(null);
      const box = viewer.getBoundingClientRect();
      // A sticky title (an item's) stays at the top of the viewer: under it as it sits there. Any other
      // title: under where it is with the page at the top.
      const below = getComputedStyle(title).position === 'sticky'
        ? box.top + viewer.clientTop + title.offsetHeight
        : title.getBoundingClientRect().bottom + viewer.scrollTop;
      const right = window.innerWidth - (box.left + viewer.clientLeft + viewer.clientWidth) + 18;
      this.ask?.placeButton({ top: Math.min(below + 14, box.bottom - 48), right });
    };
    this.placeTitle = () => place(true);
    place(true);
    if (viewer) {
      this.titleWatch = new MutationObserver(() => place());
      this.titleWatch.observe(viewer, { childList: true, subtree: true });
    }
  }

  /** Settings for this device only, in Obsidian's per-device storage: never synced with the vault. */
  private devicePrefs(): Prefs {
    const app = this.app;
    const k = (key: string) => `pluset:${key}`;
    const read = (key: string) => (app.loadLocalStorage(k(key)) ?? undefined) as unknown;
    const w = prefWatchers();
    return {
      get: async <T>(key: string) => read(key) as T | undefined,
      async set(key, value) {
        const old = read(key);
        app.saveLocalStorage(k(key), value);
        w.changed(key, value, old);
      },
      async remove(key) {
        const old = read(key);
        app.saveLocalStorage(k(key), null);
        w.changed(key, undefined, old);
      },
      watch: w.watch,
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

/**
 * Where Obsidian's top bar ends: the title bar and the top row of tab headers (which also holds the
 * window's buttons when Obsidian draws its own frame). The Ask window is kept below it.
 */
function obsidianTopBar(): number {
  let bottom = 0;
  for (const bar of document.querySelectorAll('.titlebar, .workspace-tabs.mod-top > .workspace-tab-header-container')) {
    const r = bar.getBoundingClientRect();
    if (r.height > 0 && r.top < 80) bottom = Math.max(bottom, r.bottom);
  }
  return bottom;
}
