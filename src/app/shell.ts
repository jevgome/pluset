// Pluset's main screen: classes, sources, the library, practice and the study tools beside an
// item viewer. The extension's app page (main.ts) and the Obsidian plugin both mount it. What
// only works in one of them comes in as `features`: a missing one is still shown, disabled,
// with a note saying where it works for now.

import { displayUrl, readyImages, watchAssetImages } from '../core/assets';
import { titleAddsToLabel, type Section } from '../core/model';
import type { SessionOrder } from '../core/progress';
import { getCurrentSpaceId, getSpace, hiddenKey, listSpaces, setCurrentSpaceId, updateSpace, type SourceConfig, type Space } from '../core/spaces';
import { deleteUnit, listUnits, loadUnit, type UnitMeta } from '../core/storage';
import type { StoredAiProblem } from '../ai/store';
import { BACKGROUND_KINDS, markSynced, syncedWithin, withSourceLock } from '../sources/syncLock';
import type { SourceAdapter } from '../sources/types';
import type { AgentHost } from '../agent/tools';
import type { CheatSheetPreset } from './cheatSheetPanel';
import { deleteClass } from './classes';
import { startPager } from './pager';
import { applyZoom } from './zoom';
import { fillIcons, iconButton, iconSvg, installTooltips, setTip } from './icons';
import { h, renderSection, typesetBlock } from './render';
import { runSession } from './session';

/** Quiet syncs leave HuskyCT and OneNote alone this long after any sync of them. */
const QUIET_FRESH_MS = 15 * 60_000;

export interface SourcesFeature {
  adapterFor(kind: string): SourceAdapter;
  openClassWizard(el: HTMLElement, onCreated: (s: Space) => void, onCancel?: () => void): void;
  openAddSource(el: HTMLElement, space: Space, onSaved: (s: Space) => void, onCancel: () => void): void;
  openEditSource(el: HTMLElement, space: Space, src: SourceConfig, adapter: SourceAdapter, onSaved: () => void, onCancel: () => void): void;
  openAddFiles(el: HTMLElement, space: Space, onDone: () => void): void;
  removeSource(space: Space, sourceId: string): Promise<Space | null>;
}

export interface AiFeature {
  /** The assistant's chat, in `dock`, working the screen through `host`. */
  mountAgent(dock: HTMLElement, host: AgentHost, close: () => void): { focus(): void };
  mountSettings(el: HTMLElement): void | Promise<void>;
  enabled(): Promise<boolean>;
  watchEnabled(onChange: (on: boolean) => void): void;
  listProblems(space: string): Promise<StoredAiProblem[]>;
  /** The generated problems shown under an open item. */
  sectionPanel(section: Section): HTMLElement;
  runGeneration(el: HTMLElement, sections: Section[], count: number): Promise<unknown>;
  runSummaries(el: HTMLElement, sections: Section[]): Promise<void>;
  mountCheatSheet(el: HTMLElement, space: string, sections: () => Promise<Section[]>, preset?: CheatSheetPreset): { refreshSections(): void };
}

/** Grade target: what an exam needs for a letter grade (classes with a HuskyCT source). */
export interface GradesFeature {
  /** Whether the class has what it needs (a HuskyCT course). */
  available(space: Space): boolean;
  mount(el: HTMLElement, space: Space): void;
}

export interface ShellOptions {
  sources?: SourcesFeature;
  ai?: AiFeature;
  grades?: GradesFeature;
  /** Shown on what isn't available here, e.g. "Use the browser extension for this for now." */
  unavailable: string;
  prompt(message: string, value: string): Promise<string | null>;
  confirm(message: string): Promise<boolean>;
  /** Runs before the first class is shown (the extension finds the vault here); showing in `viewer` meanwhile. */
  beforeStart?(viewer: HTMLElement): Promise<void>;
}

export interface Shell {
  /** Re-reads classes and the library (Pluset's files changed elsewhere). */
  refresh(): Promise<void>;
  /** Syncs the class's sources that can sync without asking (its notes changed). */
  syncQuietly(): Promise<void>;
  dispose(): void;
}

const LAYOUT = `
<div class="pluset-shell">
<div class="layout">
  <header class="topbar">
    <button data-id="menu" type="button" class="secondary topbar__menu" aria-expanded="false">☰ Library</button>
    <span data-id="topbar-title" class="topbar__title"></span>
  </header>
  <aside class="sidebar">
    <h1 class="brand">Pluset <span class="brand__sub">study tools</span></h1>
    <section class="panel">
      <div class="panel__head">
        <h2>Class</h2>
        <div class="icon-row">
          <span class="icon-row" data-id="class-actions">
            <button data-id="class-grades" type="button" data-icon="target" data-tip="Grade target: what you need on an exam" hidden></button>
            <button data-id="class-rename" type="button" data-icon="pencil" data-tip="Rename this class"></button>
            <button data-id="class-delete" type="button" class="icon-btn--danger" data-icon="trash" data-tip="Delete this class"></button>
          </span>
          <button data-id="class-new" type="button" data-icon="plus" data-tip="New class"></button>
        </div>
      </div>
      <div class="class-row">
        <select data-id="class-select" aria-label="Class"></select>
      </div>
    </section>
    <section class="panel" data-id="sources-panel">
      <div class="panel__head">
        <h2>Sources</h2>
        <div class="icon-row">
          <button data-id="add-files" type="button" data-icon="upload" data-tip="Add files"></button>
          <button data-id="add-source" type="button" data-icon="link" data-tip="Add a source"></button>
        </div>
      </div>
      <ul data-id="sources" class="sources"></ul>
      <ol data-id="sync-log" class="log" aria-live="polite"></ol>
    </section>
    <section class="panel panel--grow" data-id="library-panel">
      <div class="panel__head">
        <h2>Library &amp; practice</h2>
        <div class="icon-row">
          <button data-id="library-hidden" type="button" data-icon="eye" data-tip="Hidden items" hidden></button>
        </div>
      </div>
      <p class="hint">Tick items to practice or study, or click one to view it.</p>
      <div data-id="library" class="library"></div>
      <div class="practice-start">
        <label class="field">
          <span>Order</span>
          <select data-id="order">
            <option value="weakest">Weakest first</option>
            <option value="shuffle">Shuffled</option>
            <option value="book">In order</option>
          </select>
        </label>
        <label class="check ai-only"><input data-id="include-ai" type="checkbox" checked /><span>Include AI-generated problems</span></label>
        <div class="tool-row">
          <button data-id="start-practice" type="button" class="icon-btn--primary" data-icon="play" data-tip="Practice the ticked items" disabled></button>
          <span class="tool-row__sep ai-only"></span>
          <span class="gen-start ai-only">
            <button data-id="generate-ai" type="button" data-icon="sparkles" data-tip="Generate AI problems for the ticked items" disabled></button>
            <select data-id="gen-count" aria-label="Number of AI problems to generate" data-tip="How many AI problems to generate">
              <option value="3">3</option>
              <option value="5" selected>5</option>
              <option value="8">8</option>
            </select>
          </span>
          <button data-id="summarize" type="button" class="ai-only" data-icon="summary" data-tip="Summarize the ticked items" disabled></button>
          <button data-id="cheat-sheet" type="button" class="ai-only" data-icon="sheet" data-tip="Make a cheat sheet"></button>
        </div>
      </div>
    </section>
    <details class="panel">
      <summary><h2>AI settings</h2></summary>
      <div data-id="ai-settings" class="ai-settings"></div>
    </details>
  </aside>
  <main data-id="viewer" class="viewer">
    <div class="empty"><h2>Nothing open yet</h2><p>Loading…</p></div>
  </main>
  <button data-id="agent-open" type="button" class="agent-fab ai-only" data-icon="chat" data-tip="Assistant: ask, or tell Pluset what to do" hidden></button>
  <section data-id="agent" class="agent ai-only" aria-label="Assistant" hidden></section>
  <div data-id="scrim" class="scrim" hidden></div>
</div>
</div>`;

/** Narrower than this (Pluset's own width: a phone, or a narrow pane), the sidebar is a drawer. */
const NARROW = 700;

const errorMessage = (e: unknown) => (e instanceof Error ? e.message : String(e));
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

export function mountShell(root: HTMLElement, opts: ShellOptions): Shell {
  root.innerHTML = LAYOUT; // fixed markup, no data in it
  fillIcons(root);
  const $ = <T extends HTMLElement>(id: string) => {
    const el = root.querySelector<T>(`[data-id="${id}"]`);
    if (!el) throw new Error(`Missing ${id}`);
    return el;
  };
  const { sources: src, ai } = opts;
  const listeners = new AbortController();
  const on = { signal: listeners.signal };

  const classSelect = $<HTMLSelectElement>('class-select');
  const classNewBtn = $<HTMLButtonElement>('class-new');
  const classActions = $('class-actions');
  const classRenameBtn = $<HTMLButtonElement>('class-rename');
  const classGradesBtn = $<HTMLButtonElement>('class-grades');
  const classDeleteBtn = $<HTMLButtonElement>('class-delete');
  const sourcesPanel = $('sources-panel');
  const sourcesEl = $('sources');
  const addSourceBtn = $<HTMLButtonElement>('add-source');
  const addFilesBtn = $<HTMLButtonElement>('add-files');
  const syncLog = $('sync-log');
  const libraryPanel = $('library-panel');
  const libraryEl = $('library');
  const libraryHiddenBtn = $<HTMLButtonElement>('library-hidden');
  const viewer = $('viewer');
  applyZoom(viewer); // the zoom chosen last time (zoom.ts)
  // Classes go on the shell's own element: in Obsidian, `root` carries the class every style is scoped to.
  const shellEl = root.querySelector<HTMLElement>('.pluset-shell')!;
  installTooltips(root, shellEl, listeners.signal);

  /* ---------- Narrow screens: the sidebar as a drawer ---------- */

  const layout = root.querySelector<HTMLElement>('.layout')!;
  const menuBtn = $<HTMLButtonElement>('menu');
  const scrim = $('scrim');
  const topTitle = $('topbar-title');
  const narrow = () => root.clientWidth > 0 && root.clientWidth <= NARROW;
  function setMenu(open: boolean) {
    layout.classList.toggle('is-menu-open', open);
    menuBtn.setAttribute('aria-expanded', String(open));
    scrim.hidden = !open;
  }
  menuBtn.addEventListener('click', () => setMenu(!layout.classList.contains('is-menu-open')), on);
  scrim.addEventListener('click', () => setMenu(false), on);
  root.addEventListener('keydown', (e) => e.key === 'Escape' && layout.classList.contains('is-menu-open') && setMenu(false), on);
  const orderSelect = $<HTMLSelectElement>('order');
  const startPracticeBtn = $<HTMLButtonElement>('start-practice');
  const includeAiBox = $<HTMLInputElement>('include-ai');
  const generateAiBtn = $<HTMLButtonElement>('generate-ai');
  const genCountSelect = $<HTMLSelectElement>('gen-count');
  const cheatSheetBtn = $<HTMLButtonElement>('cheat-sheet');
  const summarizeBtn = $<HTMLButtonElement>('summarize');

  /** The class shown in the sidebar. */
  let space: Space | null = null;
  let openUnit: string | null = null;
  /** The open item's key (class/item) while its reading position is being tracked. */
  let positionKey: string | null = null;
  /** Units ticked in the library (labels within the current class), remembered per class on this device. */
  const selected = new Set<string>();
  const TICKED_KEY = 'pluset:ticked';
  const readTicked = (): Record<string, string[]> => {
    try {
      return JSON.parse(localStorage.getItem(TICKED_KEY) ?? '{}') as Record<string, string[]>;
    } catch {
      return {};
    }
  };
  /** The class whose ticks `selected` holds (null until loaded): only those are saved. */
  let tickedSpace: string | null = null;
  const loadTicked = (spaceId: string | null) => {
    if (spaceId === tickedSpace) return;
    tickedSpace = spaceId;
    selected.clear();
    if (spaceId) for (const u of readTicked()[spaceId] ?? []) selected.add(u);
  };
  const saveTicked = () => {
    if (!tickedSpace) return;
    const all = readTicked();
    if (selected.size) all[tickedSpace] = [...selected];
    else delete all[tickedSpace];
    localStorage.setItem(TICKED_KEY, JSON.stringify(all));
  };
  /** The open cheat sheet panel, told when the ticked items change. */
  let cheatSheet: { panel: { refreshSections(): void }; el: HTMLElement } | null = null;

  /** Marks a control as not available here, with the reason on hover. */
  const unavailable = (el: HTMLButtonElement | HTMLSelectElement | HTMLInputElement) => {
    el.disabled = true;
    if (el.dataset.tip) el.dataset.tip = `${el.dataset.tip}: ${opts.unavailable}`;
    else el.title = opts.unavailable;
    el.closest('label')?.setAttribute('title', opts.unavailable);
  };
  if (!src) [classNewBtn, addSourceBtn, addFilesBtn].forEach(unavailable);
  if (!ai) {
    [includeAiBox, generateAiBtn, genCountSelect, summarizeBtn, cheatSheetBtn].forEach(unavailable);
    includeAiBox.checked = false;
    $('ai-settings').append(h('p', { class: 'hint' }, `AI features: ${opts.unavailable}`));
  }

  function log(text: string, tone: 'ok' | 'error' | 'info' = 'info') {
    const li = h('li', {}, text);
    li.dataset.tone = tone;
    syncLog.append(li);
    li.scrollIntoView({ block: 'nearest' });
  }

  /** A panel for an AI task (problems, summaries, a cheat sheet), hidden while AI is off. */
  function aiPanel(): HTMLElement {
    const el = viewerPanel();
    el.classList.add('ai-only');
    return el;
  }

  /** A fresh panel in the viewer (closing whatever was open there). */
  function viewerPanel(): HTMLElement {
    setMenu(false);
    topTitle.textContent = space?.name ?? '';
    openUnit = null;
    positionKey = null;
    viewer.scrollTop = 0;
    const el = h('div', { class: 'zy-section' });
    viewer.replaceChildren(el);
    return el;
  }

  function showEmpty() {
    topTitle.textContent = space?.name ?? '';
    // On a narrow screen, nothing to read yet: the library is where to go.
    if (narrow()) setMenu(true);
    openUnit = null;
    positionKey = null;
    const hint = space
      ? src
        ? 'Sync a source or add files, then pick an item from the library.'
        : 'Pick an item from the library.'
      : src
        ? 'Create a class to get started.'
        : 'No classes yet. Create one in the Pluset browser extension for now; it shows here once it’s in the vault.';
    viewer.replaceChildren(h('div', { class: 'empty' }, h('h2', {}, space ? space.name : 'Nothing open yet'), h('p', {}, hint)));
  }

  /* ---------- Classes ---------- */

  async function refreshClasses() {
    const spaces = await listSpaces();
    const current = await getCurrentSpaceId();
    space = current ? await getSpace(current) : null;
    loadTicked(space?.id ?? null);
    classSelect.replaceChildren(...spaces.map((s) => h('option', { value: s.id }, s.name)));
    if (space) classSelect.value = space.id;
    const has = Boolean(space);
    classSelect.hidden = !has;
    classActions.hidden = !has;
    sourcesPanel.hidden = !has;
    libraryPanel.hidden = !has;
    renderSources();
  }

  async function switchClass(id: string | null) {
    await setCurrentSpaceId(id);
    syncLog.replaceChildren();
    await refreshClasses();
    await refreshLibrary();
    await showLastOpen();
    void syncQuietly();
  }

  /** Syncs the sources that can sync without asking (a notes folder Chrome lets Pluset view), so edited notes show up on their own. */
  let lastQuiet = 0;
  async function syncQuietly() {
    if (!space || !src) return;
    lastQuiet = Date.now();
    for (const s of space.sources) {
      const adapter = src.adapterFor(s.kind);
      // HuskyCT and OneNote: not when the other app (the extension, or Obsidian) has just synced it.
      if (BACKGROUND_KINDS.includes(s.kind) && syncedWithin(s.lastSync, QUIET_FRESH_MS)) continue;
      if (s.lastSync && !adapter.syncsElsewhere && adapter.canSyncQuietly && (await adapter.canSyncQuietly(s.config as never))) await syncSource(s.id, true);
    }
  }
  // Coming back (e.g. after editing notes) checks again.
  document.addEventListener(
    'visibilitychange',
    () => {
      if (document.visibilityState === 'visible' && Date.now() - lastQuiet > 15_000) void syncQuietly();
    },
    on,
  );

  function welcome() {
    if (!src) return showEmpty();
    src.openClassWizard(viewerPanel(), (s) => void switchClass(s.id).then(() => afterCreate(s)));
  }

  /** After creating a class: sync the sources that sync automatically, and point at Add files for the rest. */
  async function afterCreate(s: Space) {
    if (!src) return;
    const auto = s.sources.filter((x) => src.adapterFor(x.kind).status === 'auto');
    const manual = s.sources.filter((x) => src.adapterFor(x.kind).status !== 'auto');
    for (const x of auto) {
      const elsewhere = src.adapterFor(x.kind).syncsElsewhere;
      if (elsewhere) log(`${x.name}: ${elsewhere}`);
      else await syncSource(x.id);
    }
    if (manual.length) {
      src.openAddFiles(viewerPanel(), s, () => void refreshClasses().then(refreshLibrary));
      log(`${manual.map((m) => m.name).join(', ')}: add the notes with “Add files” for now.`);
    }
  }

  classSelect.addEventListener('change', () => void switchClass(classSelect.value));
  classNewBtn.addEventListener('click', () =>
    src?.openClassWizard(
      viewerPanel(),
      (s) => void switchClass(s.id).then(() => afterCreate(s)),
      () => showEmpty(),
    ),
  );
  classRenameBtn.addEventListener('click', async () => {
    if (!space) return;
    const name = (await opts.prompt('Rename this class:', space.name))?.trim();
    if (!name) return;
    await updateSpace(space.id, (s) => ({ ...s, name }));
    await refreshClasses();
  });
  classDeleteBtn.addEventListener('click', async () => {
    if (!space) return;
    const n = (await listUnits(space.id)).length;
    const ok = await opts.confirm(`Delete “${space.name}” and everything in it (${plural(n, 'item')}, its generated problems, summaries, cheat sheets and practice history)? This can’t be undone.`);
    if (!ok) return;
    await deleteClass(space, src ? (s) => src.adapterFor(s.kind).forget?.(s.config as never) : undefined);
    await switchClass((await listSpaces())[0]?.id ?? null);
  });

  /* ---------- Sources ---------- */

  /** Each automatically synced source's Sync button, to show while it syncs. */
  const syncButtons = new Map<string, HTMLButtonElement>();

  function renderSources() {
    sourcesEl.replaceChildren();
    syncButtons.clear();
    classGradesBtn.hidden = !space || !opts.grades?.available(space);
    if (!space) return;
    if (!space.sources.length) sourcesEl.append(h('li', { class: 'hint' }, 'No sources yet.'));
    for (const s of space.sources) {
      const adapter = src?.adapterFor(s.kind);
      const auto = adapter ? adapter.status === 'auto' : false;
      const sync = !adapter || auto ? iconButton('refresh', `Sync ${s.name}`, 'sources__sync') : iconButton('upload', `Add files to ${s.name}`);
      const edit = iconButton('settings', `${s.name} settings`);
      const remove = iconButton('x', `Remove ${s.name}`, 'icon-btn--danger');
      if (src && adapter) {
        sync.addEventListener('click', () => (auto ? void syncSource(s.id) : src.openAddFiles(viewerPanel(), space!, () => void refreshClasses().then(refreshLibrary))));
        if (adapter.syncsElsewhere) {
          sync.disabled = true;
          setTip(sync, adapter.syncsElsewhere);
        } else if (auto) syncButtons.set(s.id, sync);
        edit.addEventListener('click', () => editSource(s));
        remove.addEventListener('click', async () => {
          const n = (await listUnits(space!.id)).filter((u) => u.source === s.id).length;
          if (!(await opts.confirm(`Remove the ${s.name} source${n ? ` and its ${plural(n, 'item')}` : ''} from ${space!.name}?`))) return;
          await src.removeSource(space!, s.id);
          await refreshClasses();
          await refreshLibrary();
        });
      } else [sync, edit, remove].forEach(unavailable);
      const when = s.lastSync ? `synced ${new Date(s.lastSync).toLocaleDateString()}` : adapter?.status === 'planned' ? 'automatic sync coming soon' : '';
      sourcesEl.append(
        h(
          'li',
          { class: 'sources__item' },
          h('div', { class: 'sources__head' }, h('strong', {}, s.name), h('span', { class: 'icon-row' }, sync, edit, remove)),
          adapter ? h('div', { class: 'sources__summary' }, adapter.summary(s.config as never)) : null,
          when ? h('div', { class: 'sources__meta' }, h('span', { class: 'zy-muted' }, when)) : null,
        ),
      );
    }
    showSyncing();
  }

  /** Opens a source's settings; saving re-syncs a source that syncs automatically. */
  function editSource(s: SourceConfig) {
    if (!space || !src) return;
    const adapter = src.adapterFor(s.kind);
    src.openEditSource(viewerPanel(), space, s, adapter, () => void refreshClasses().then(() => (showEmpty(), adapter.status === 'auto' && !adapter.syncsElsewhere ? syncSource(s.id) : undefined)), showEmpty);
  }

  /**
   * The sync running now. `quiet`: started on its own, so it says nothing at the end unless
   * something changed. `shown`: its progress is in the log (a click on its button shows or hides
   * it). `lines`: all its progress so far, to show again.
   */
  let syncing: { sourceId: string; name: string; quiet: boolean; shown: boolean; lines: string[] } | null = null;

  /** Marks the Sync button of the source being synced. */
  function showSyncing() {
    for (const [id, button] of syncButtons) {
      const busy = syncing?.sourceId === id;
      button.classList.toggle('is-busy', busy);
      const name = space?.sources.find((s) => s.id === id)?.name ?? '';
      setTip(button, !busy ? `Sync ${name}` : syncing!.shown ? 'Syncing now. Click to hide its progress.' : 'Syncing now. Click to see its progress.');
    }
  }

  /** Syncs one source. `quiet` (on its own, not clicked): says nothing unless something changed or failed. */
  async function syncSource(sourceId: string, quiet = false) {
    if (!space || !src) return;
    if (syncing) {
      // Only one sync at a time. A click during one shows what it's doing instead of nothing.
      if (quiet) return;
      if (syncing.sourceId !== sourceId) {
        log(`Still syncing ${syncing.name}. This one can sync once it’s done.`, 'error');
        return;
      }
      // Its own button shows or hides its progress.
      syncing.shown = !syncing.shown;
      syncLog.replaceChildren();
      if (syncing.shown) {
        log(`Syncing ${syncing.name}…${syncing.quiet ? ' (it started on its own)' : ''}`);
        syncing.lines.forEach((m) => log(m));
      }
      showSyncing();
      return;
    }
    const s = space.sources.find((x) => x.id === sourceId);
    if (!s) return;
    const adapter = src.adapterFor(s.kind);
    if (!adapter.sync) return;
    const run = { sourceId, name: s.name, quiet, shown: !quiet, lines: [] as string[] };
    syncing = run;
    showSyncing();
    const say = (m: string) => {
      run.lines.push(m);
      if (run.shown) log(m);
    };
    if (!quiet) {
      syncLog.replaceChildren();
      log(`Syncing ${s.name}…`);
    }
    const controller = new AbortController();
    try {
      const locked = await withSourceLock(s.id, () => adapter.sync!({ space: space!, source: s as never, onProgress: say, signal: controller.signal }));
      if (!locked.ran) {
        if (!quiet) log(`${s.name} is already syncing (in the background, or in another window). Its changes show up once it’s done.`);
        return;
      }
      const res = locked.value;
      const changed = res.added + res.updated + (res.removed ?? 0);
      // Started on its own and never looked at: a word only if something changed or failed.
      const unseen = run.quiet && !run.shown;
      if (unseen && !changed && !res.failed.length) return;
      if (!run.shown) {
        // Its progress was hidden: just what changed, then the result.
        syncLog.replaceChildren();
        log(changed ? `${s.name} changed since last time:` : `Synced ${s.name}.`);
        run.lines.filter((m) => /^[✓↻−]/.test(m)).forEach((m) => log(m));
      }
      if (res.message) log(res.message, changed || res.unchanged ? 'info' : 'error');
      if (res.needsSetup && !unseen) editSource(s);
      for (const f of res.failed) log(`✗ ${f}`, 'error');
      if (changed || res.unchanged) {
        const parts = [res.added && `${res.added} new`, res.updated && `${res.updated} updated`, res.removed && `${res.removed} removed`, res.unchanged && `${res.unchanged} unchanged`].filter(Boolean);
        log(res.unchanged === undefined ? `Done: ${plural(res.added + res.updated, 'item')} synced.` : `Done: ${parts.join(', ')}.`, 'ok');
        await markSynced(space!.id, s.id);
      }
    } catch (e) {
      log(`✗ ${errorMessage(e)}`, 'error');
    } finally {
      syncing = null;
      showSyncing();
      await refreshClasses();
      await refreshLibrary();
    }
  }

  addSourceBtn.addEventListener('click', () => {
    if (space && src) src.openAddSource(viewerPanel(), space, (s) => void refreshClasses().then(() => afterCreate({ ...s, sources: s.sources.slice(space!.sources.length) })), showEmpty);
  });
  addFilesBtn.addEventListener('click', () => {
    if (space && src) src.openAddFiles(viewerPanel(), space, () => void refreshClasses().then(refreshLibrary));
  });

  /* ---------- Library ---------- */

  /** Redraws the library, keeping the sidebar scrolled where it was. */
  async function refreshLibrary() {
    if (!space) return void libraryEl.replaceChildren();
    const units = await listUnits(space.id);
    const out = libraryContent(space, units);
    // Swapped in one go (not emptied first), so the sidebar keeps its height and scroll position.
    const sidebar = libraryEl.closest<HTMLElement>('.sidebar');
    const top = sidebar?.scrollTop ?? 0;
    libraryEl.replaceChildren(...out);
    if (sidebar) sidebar.scrollTop = top;
  }

  /** Marks the open item in the library without redrawing it. */
  function markOpen() {
    for (const b of libraryEl.querySelectorAll<HTMLElement>('.library__open')) {
      if (b.dataset.unit !== openUnit) {
        b.removeAttribute('aria-current');
        continue;
      }
      b.setAttribute('aria-current', 'true');
      // The folders it's in unfold, so the open item shows (not remembered).
      for (let f = b.closest('.library__folder'); f; f = f.parentElement?.closest('.library__folder') ?? null) showFolder(f, true);
    }
  }

  /* ---------- Library tree ---------- */

  // Sources and their folders start folded; the ones opened are remembered, per class (kept across
  // reloads and restarts, on this device).
  const EXPANDED_KEY = 'pluset:expanded';
  const expanded = new Set<string>(
    (() => {
      try {
        return JSON.parse(localStorage.getItem(EXPANDED_KEY) ?? '[]') as string[];
      } catch {
        return [];
      }
    })(),
  );
  localStorage.removeItem('pluset:collapsed'); // from when everything started unfolded
  const saveExpanded = () => localStorage.setItem(EXPANDED_KEY, JSON.stringify([...expanded].slice(-1000)));

  /** Shows a source or folder unfolded or folded (without remembering it). */
  function showFolder(folder: Element, open: boolean) {
    const head = folder.querySelector(':scope > .library__head');
    const list = folder.querySelector<HTMLElement>(':scope > .library__list');
    if (!head || !list) return;
    list.hidden = !open;
    head.querySelector('.library__fold')?.setAttribute('aria-expanded', String(open));
    head.classList.toggle('library__head--shut', !open);
  }

  /** A source or folder in the library, with what's in it in order. */
  interface TreeFolder {
    name: string;
    path: string[];
    kids: (TreeFolder | UnitMeta)[];
    folders: Map<string, TreeFolder>;
  }
  const isFolder = (k: TreeFolder | UnitMeta): k is TreeFolder => 'kids' in k;

  /** Where an item sits in its source: its folders, or (zyBooks) its chapter. */
  const folderOf = (m: UnitMeta): string[] => (m.folder?.length ? m.folder : m.zy ? [`Chapter ${m.zy.chapter}`] : []);

  /** The source's items as a tree: folders where their first item is, everything in its order. */
  function buildTree(name: string, metas: UnitMeta[]): TreeFolder {
    const root: TreeFolder = { name, path: [], kids: [], folders: new Map() };
    for (const m of metas) {
      let at = root;
      for (const part of folderOf(m)) {
        let next = at.folders.get(part);
        if (!next) {
          next = { name: part, path: [...at.path, part], kids: [], folders: new Map() };
          at.folders.set(part, next);
          at.kids.push(next);
        }
        at = next;
      }
      at.kids.push(m);
    }
    return root;
  }
  const unitsIn = (f: TreeFolder): string[] => f.kids.flatMap((k) => (isFolder(k) ? unitsIn(k) : [k.unit]));

  /** Hides or shows again things in the class's library (saved in the class, so every device and app agrees). */
  async function changeHidden(keys: string[], hide: boolean) {
    if (!space) return;
    const next = await updateSpace(space.id, (s) => {
      const set = new Set(s.hidden ?? []);
      for (const k of keys) (hide ? set.add(k) : set.delete(k));
      return { ...s, hidden: [...set] };
    });
    if (next) space = next;
    await refreshLibrary();
  }

  /** The source or folder tree without what's hidden (and folders left empty by it). */
  function withoutHidden(sourceId: string, f: TreeFolder, hidden: Set<string>): TreeFolder | null {
    if (hidden.has(hiddenKey.folder(sourceId, f.path))) return null;
    const kids = f.kids.flatMap((k): (TreeFolder | UnitMeta)[] => {
      if (!isFolder(k)) return hidden.has(hiddenKey.item(k.unit)) ? [] : [k];
      const kept = withoutHidden(sourceId, k, hidden);
      return kept ? [kept] : [];
    });
    return kids.length ? { ...f, kids } : null;
  }

  /** A small eye button that hides a row from the library. */
  function hideButton(what: string, key: string) {
    const b = iconButton('eyeOff', `Hide ${what}`, 'library__hide');
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      void changeHidden([key], true);
    });
    return b;
  }

  function libraryContent(space: Space, units: UnitMeta[]): Node[] {
    const present = new Set(units.map((u) => u.unit));
    for (const k of selected) if (!present.has(k)) selected.delete(k);
    updateButtons();
    if (!units.length) return [h('p', { class: 'hint' }, src ? 'Nothing here yet. Sync a source or add files.' : 'Nothing here yet.')];
    const hidden = new Set(space.hidden ?? []);
    libraryHiddenBtn.hidden = !hidden.size;
    setTip(libraryHiddenBtn, `Hidden items (${hidden.size}): show or restore them`);
    const bySource = new Map<string, UnitMeta[]>();
    for (const u of units) bySource.set(u.source, [...(bySource.get(u.source) ?? []), u]);

    // Every checkbox, to show the ticks again after any change.
    const groups: { box: HTMLInputElement; units: string[] }[] = [];
    const items: { box: HTMLInputElement; unit: string }[] = [];
    const showTicks = () => {
      for (const it of items) it.box.checked = selected.has(it.unit);
      for (const g of groups) {
        const n = g.units.filter((u) => selected.has(u)).length;
        g.box.checked = n > 0 && n === g.units.length;
        g.box.indeterminate = n > 0 && n < g.units.length;
        // Partly ticked: how many, when that fits in the box (1 to 9); else a dash.
        if (g.box.indeterminate && n <= 9) g.box.dataset.count = String(n);
        else delete g.box.dataset.count;
      }
      updateButtons();
    };
    libraryTicks = showTicks;

    const itemRow = (m: UnitMeta, depth: number) => {
      const box = h('input', { type: 'checkbox', class: 'library__tick', 'aria-label': `Select ${m.unit}` }) as HTMLInputElement;
      tickUnits.set(box, [m.unit]);
      box.addEventListener('change', () => {
        if (box.checked) selected.add(m.unit);
        else selected.delete(m.unit);
        showTicks();
      });
      items.push({ box, unit: m.unit });
      const showTitle = titleAddsToLabel(m.unit, m.title);
      const open = h('button', { type: 'button', class: 'library__open', title: `${m.unit}${showTitle ? ` ${m.title}` : ''}` }, h('span', { class: 'library__num' }, m.unit), showTitle ? ` ${m.title}` : '');
      open.dataset.unit = m.unit;
      if (m.unit === openUnit) open.setAttribute('aria-current', 'true');
      open.addEventListener('click', () => void openSection(m));
      // Get it ready while the pointer rests on it, or from the moment the button is pressed.
      let dwell: ReturnType<typeof setTimeout> | undefined;
      open.addEventListener('pointerenter', () => (dwell = setTimeout(() => prefetch(m), 120)));
      open.addEventListener('pointerleave', () => clearTimeout(dwell));
      open.addEventListener('pointerdown', () => prefetch(m));
      const del = iconButton('x', `Delete ${m.unit}`, 'library__delete icon-btn--danger');
      del.addEventListener('click', async () => {
        if (!(await opts.confirm(`Delete “${m.unit}” from ${space.name}?`))) return;
        await deleteUnit(m.space, m.unit);
        if (m.unit === openUnit) showEmpty();
        if (lastOpen[m.space] === m.unit) rememberOpen(m.space, null);
        await refreshLibrary();
      });
      const li = h('li', { class: 'library__item' }, box, open, hideButton(m.unit, hiddenKey.item(m.unit)), del);
      li.style.setProperty('--depth', String(depth + (m.depth ?? 0)));
      return li;
    };

    /** A source or folder: a row to fold it and tick all of it, then what's in it, indented. */
    const folderNode = (sourceId: string, f: TreeFolder, depth: number): HTMLElement => {
      const key = [space.id, sourceId, ...f.path].join('\u0000');
      const all = unitsIn(f);
      const box = h('input', { type: 'checkbox', class: 'library__tick', 'aria-label': `Select all of ${f.name}` }) as HTMLInputElement;
      tickUnits.set(box, all);
      box.addEventListener('change', () => {
        for (const u of all) (box.checked ? selected.add(u) : selected.delete(u));
        showTicks();
      });
      groups.push({ box, units: all });
      const toggle = h('button', { type: 'button', class: 'library__fold', 'aria-label': `Fold ${f.name}` });
      toggle.innerHTML = iconSvg('chevron'); // fixed markup
      const name = h('span', { class: 'library__folder-name', title: f.name }, f.name);
      const head = h('div', { class: `library__head${depth ? '' : ' library__book'}` }, toggle, box, name, hideButton(f.name, hiddenKey.folder(sourceId, f.path)));
      head.style.setProperty('--depth', String(depth));
      const list = h('ul', { class: 'library__list' }, ...f.kids.map((k) => (isFolder(k) ? folderNode(sourceId, k, depth + 1) : itemRow(k, depth + 1))));
      const el = h(depth ? 'li' : 'div', { class: 'library__folder' }, head, list);
      // Folded unless opened before, or the open item is inside.
      showFolder(el, expanded.has(key) || (!!openUnit && all.includes(openUnit)));
      const flip = () => {
        const open = !!list.hidden; // folded now: unfold it
        if (open) expanded.add(key);
        else expanded.delete(key);
        saveExpanded();
        showFolder(el, open);
      };
      toggle.addEventListener('click', flip);
      name.addEventListener('click', flip);
      return el;
    };

    const out: Node[] = [];
    for (const [sourceId, metas] of bySource) {
      const name = space.sources.find((s) => s.id === sourceId)?.name ?? 'Other';
      const tree = withoutHidden(sourceId, buildTree(name, metas), hidden);
      if (tree) out.push(folderNode(sourceId, tree, 0));
    }
    // Ticked items that are now hidden aren't practiced or studied.
    const shown = new Set(items.map((i) => i.unit));
    for (const k of selected) if (!shown.has(k)) selected.delete(k);
    showTicks();
    if (!out.length) out.push(h('p', { class: 'hint' }, 'Everything here is hidden. Use the eye button above to show it again.'));
    return out;
  }

  /** The hidden things of the class, each with a button to show it again. */
  async function showHiddenList() {
    if (!space) return;
    const el = viewerPanel();
    markOpen();
    const units = await listUnits(space.id);
    const byUnit = new Map(units.map((u) => [u.unit, u]));
    const render = () => {
      const keys = space?.hidden ?? [];
      const describe = (key: string) => {
        const [kind, ...rest] = key.split('\u0000');
        if (kind === 'item') {
          const u = byUnit.get(rest[0]!);
          const title = u && titleAddsToLabel(u.unit, u.title) ? ` ${u.title}` : '';
          const source = u ? space?.sources.find((s) => s.id === u.source)?.name : null;
          return { label: `${rest[0]}${title}`, where: u ? (source ?? '') : 'no longer in the library' };
        }
        const [sourceId, ...path] = rest;
        const source = space?.sources.find((s) => s.id === sourceId)?.name ?? 'Other';
        return path.length ? { label: `📁 ${path[path.length - 1]}`, where: [source, ...path.slice(0, -1)].join(' › ') } : { label: `📁 ${source}`, where: 'the whole source' };
      };
      const rows = keys.map((key) => {
        const { label, where } = describe(key);
        const show = h('button', { type: 'button', class: 'secondary' }, 'Show again') as HTMLButtonElement;
        show.addEventListener('click', async () => {
          await changeHidden([key], false);
          render();
        });
        return h('li', { class: 'hidden-list__row' }, h('span', { class: 'hidden-list__name' }, label, where ? h('span', { class: 'hint' }, ` · ${where}`) : ''), show);
      });
      const all = h('button', { type: 'button' }, 'Show everything again') as HTMLButtonElement;
      all.addEventListener('click', async () => {
        await changeHidden(keys, false);
        render();
      });
      el.replaceChildren(
        h('h2', {}, `Hidden in ${space?.name ?? 'this class'}`),
        keys.length
          ? h('div', {}, h('p', { class: 'hint' }, 'These are left out of the library (and of practice and study tools). They still sync.'), h('ul', { class: 'hidden-list' }, ...rows), all)
          : h('p', { class: 'hint' }, 'Nothing is hidden. Hide an item or folder with the eye button that appears when you point at it in the library.'),
      );
    };
    render();
  }
  libraryHiddenBtn.addEventListener('click', () => void showHiddenList());

  /** Shows the library's ticks again (set by libraryContent). */
  let libraryTicks = () => {};
  /** The items each library checkbox ticks: an item's own, or everything in a folder or source. */
  const tickUnits = new WeakMap<HTMLInputElement, string[]>();

  // Press on an item's or a folder's checkbox and drag up or down: every row passed over is
  // ticked (or unticked) like the first one, a folder with all that's in it. Dragging back undoes
  // the ones left behind.
  let tickDrag: { boxes: HTMLInputElement[]; from: number; to: number; on: boolean; before: Set<string>; pointer: number } | null = null;
  let swallowClick = false;
  libraryEl.addEventListener(
    'pointerdown',
    (e) => {
      const box = (e.target as HTMLElement).closest<HTMLInputElement>('input.library__tick');
      if (!box || e.button !== 0) return;
      e.preventDefault(); // no text selection, no scrolling with a finger
      const boxes = [...libraryEl.querySelectorAll<HTMLInputElement>('input.library__tick')].filter((b) => b.getClientRects().length);
      const from = boxes.indexOf(box);
      if (from < 0) return;
      tickDrag = { boxes, from, to: from, on: !box.checked, before: new Set(selected), pointer: e.pointerId };
      swallowClick = true; // the click that ends the press would toggle it back
      applyTickDrag();
    },
    on,
  );
  function applyTickDrag() {
    if (!tickDrag) return;
    const { boxes, from, to, on: tick, before } = tickDrag;
    const [lo, hi] = from < to ? [from, to] : [to, from];
    selected.clear();
    for (const u of before) selected.add(u);
    for (const b of boxes.slice(lo, hi + 1)) for (const u of tickUnits.get(b) ?? []) (tick ? selected.add(u) : selected.delete(u));
    libraryTicks();
  }
  window.addEventListener(
    'pointermove',
    (e) => {
      if (!tickDrag || e.pointerId !== tickDrag.pointer) return;
      // The item or folder row under the pointer (anywhere across it), or the nearest one above or below.
      const { boxes } = tickDrag;
      let to = tickDrag.to;
      const first = boxes[0]!.getBoundingClientRect();
      const last = boxes[boxes.length - 1]!.getBoundingClientRect();
      if (e.clientY < first.top) to = 0;
      else if (e.clientY > last.bottom) to = boxes.length - 1;
      else {
        const row = document.elementFromPoint(first.left + first.width / 2, e.clientY)?.closest('li.library__item, .library__head');
        const b = row?.querySelector<HTMLInputElement>(':scope > input.library__tick');
        const i = b ? boxes.indexOf(b) : -1;
        if (i >= 0) to = i;
      }
      if (to !== tickDrag.to) {
        tickDrag.to = to;
        applyTickDrag();
      }
    },
    on,
  );
  const endTickDrag = (e: PointerEvent) => {
    if (!tickDrag || e.pointerId !== tickDrag.pointer) return;
    tickDrag = null;
    setTimeout(() => (swallowClick = false), 0);
  };
  window.addEventListener('pointerup', endTickDrag, on);
  window.addEventListener('pointercancel', endTickDrag, on);
  libraryEl.addEventListener(
    'click',
    (e) => {
      if (!swallowClick || !(e.target as HTMLElement).matches('input.library__tick')) return;
      swallowClick = false;
      e.preventDefault(); // keeps the tick the drag set
    },
    { ...on, capture: true },
  );

  /* ---------- Reading position ---------- */

  // Where each item was scrolled to, so it reopens there (kept across reloads, on this device).
  const POSITIONS_KEY = 'pluset:positions';
  const positions: Record<string, number> = (() => {
    try {
      return JSON.parse(localStorage.getItem(POSITIONS_KEY) ?? '{}') as Record<string, number>;
    } catch {
      return {};
    }
  })();
  let savePositions: ReturnType<typeof setTimeout> | undefined;
  const writePositions = () => {
    clearTimeout(savePositions);
    savePositions = undefined;
    const keys = Object.keys(positions);
    for (const k of keys.slice(0, Math.max(0, keys.length - 300))) delete positions[k];
    localStorage.setItem(POSITIONS_KEY, JSON.stringify(positions));
  };
  viewer.addEventListener(
    'scroll',
    () => {
      if (!positionKey) return;
      delete positions[positionKey];
      positions[positionKey] = Math.round(viewer.scrollTop); // most recent last
      clearTimeout(savePositions);
      savePositions = setTimeout(writePositions, 300);
    },
    { passive: true },
  );
  // Closing or reloading right after scrolling still keeps the place.
  window.addEventListener('pagehide', () => savePositions !== undefined && writePositions(), on);

  // The item open in each class, reopened on reload or when the class is picked again.
  const OPEN_KEY = 'pluset:open';
  const lastOpen: Record<string, string> = (() => {
    try {
      return JSON.parse(localStorage.getItem(OPEN_KEY) ?? '{}') as Record<string, string>;
    } catch {
      return {};
    }
  })();
  function rememberOpen(spaceId: string, unit: string | null) {
    if (unit) lastOpen[spaceId] = unit;
    else delete lastOpen[spaceId];
    localStorage.setItem(OPEN_KEY, JSON.stringify(lastOpen));
  }

  /** Shows the class's last open item, if it still exists; else the class's start page. */
  async function showLastOpen() {
    if (!space) return welcome();
    const unit = lastOpen[space.id];
    const meta = unit ? (await listUnits(space.id)).find((u) => u.unit === unit) : undefined;
    if (meta) await openSection(meta);
    else showEmpty();
  }

  /** Items read ahead (prefetch), each used by the next openSection of it. */
  const prefetched = new Map<string, Promise<Section | null>>();
  /** Reads an item about to be opened, and decodes its first images if it opens at the top. */
  function prefetch(m: UnitMeta) {
    const key = `${m.space}/${m.unit}`;
    if (prefetched.has(key) || m.unit === openUnit) return;
    const p = loadUnit(m.space, m.unit).catch(() => null);
    prefetched.set(key, p);
    while (prefetched.size > 6) prefetched.delete(prefetched.keys().next().value!);
    if ((positions[key] ?? 0) > 200) return;
    void p.then((section) => {
      // Images are <img src="asset:..."> in a block's HTML, or an image's "url" (not a slide's text layer).
      const found = [...JSON.stringify(section?.blocks ?? []).matchAll(/(?:src=\\"|"url":")(asset:[^"\\]+)/g)].map((x) => x[1]!);
      const urls = [...new Set(found)].slice(0, 2);
      for (const url of urls) {
        void displayUrl(url).then((src) => {
          if (!src) return;
          const img = new Image();
          img.src = src;
          return img.decode().catch(() => {});
        });
      }
    });
  }

  /** Typesets the open item's other blocks as they come within a few screens of view. */
  let mathObserver: IntersectionObserver | null = null;
  function typesetWhenNear(item: HTMLElement) {
    mathObserver?.disconnect();
    mathObserver = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (!e.isIntersecting) continue;
          typesetBlock(e.target as HTMLElement);
          mathObserver?.unobserve(e.target);
        }
      },
      { root: viewer, rootMargin: '2000px 0px' },
    );
    for (const b of item.querySelectorAll<HTMLElement>(':scope > .zy-block:not([data-typeset])')) mathObserver.observe(b);
  }

  let opening = 0;
  async function openSection(m: UnitMeta) {
    const ticket = ++opening;
    setMenu(false);
    const t0 = performance.now();
    let t1 = t0;
    let t2 = t0;
    try {
      const ahead = prefetched.get(`${m.space}/${m.unit}`);
      prefetched.delete(`${m.space}/${m.unit}`);
      const section = (await ahead) ?? (await loadUnit(m.space, m.unit));
      if (!section) throw new Error('It’s missing from storage.');
      t1 = performance.now();
      const key = `${m.space}/${m.unit}`;
      const top = positions[key] ?? 0;
      // Lay it out unseen first, and get ready only the images that will be on screen at its
      // reading position (briefly), so it appears whole instead of flickering. The rest load after.
      const parts = [renderSection(section, { mathLater: true }), ...(ai ? [ai.sectionPanel(section)] : [])];
      const staging = h('div', { class: 'viewer-staging', 'aria-hidden': 'true' }, ...parts);
      const pad = getComputedStyle(viewer);
      staging.style.width = `${viewer.clientWidth - parseFloat(pad.paddingLeft) - parseFloat(pad.paddingRight)}px`;
      viewer.append(staging);
      const origin = staging.getBoundingClientRect().top - parseFloat(pad.paddingTop);
      const from = top - 200;
      const to = top + viewer.clientHeight + 200;
      // Blocks below the screen aren't laid out until scrolled to (content-visibility in
      // styles.css): lay out for real the ones from the top down to the reading position's
      // screen, so the position is exact, and look for images only in those.
      const laidOut: HTMLElement[] = [];
      for (const b of parts[0]!.querySelectorAll<HTMLElement>(':scope > .zy-block')) {
        typesetBlock(b);
        b.classList.add('zy-block--shown');
        laidOut.push(b);
        if (b.getBoundingClientRect().bottom - origin > to) break;
      }
      const visible = laidOut.flatMap((b) => [...b.querySelectorAll<HTMLImageElement>('img')]).filter((img) => {
        const r = img.getBoundingClientRect();
        return r.bottom - origin >= from && r.top - origin <= to;
      });
      t2 = performance.now();
      await readyImages(visible.slice(0, 8));
      if (ticket !== opening) return staging.remove(); // another item was opened meanwhile
      positionKey = null;
      openUnit = m.unit;
      rememberOpen(m.space, m.unit);
      // Shown where it was laid out (not moved), so the browser doesn't lay it all out again.
      for (const old of [...viewer.children]) if (old !== staging) old.remove();
      staging.className = 'viewer-item';
      staging.removeAttribute('aria-hidden');
      staging.style.width = '';
      viewer.scrollTop = top;
      typesetWhenNear(parts[0]!);
      startPager(parts[0]!, viewer);
      positionKey = key;
      markOpen();
      topTitle.textContent = titleAddsToLabel(m.unit, m.title) ? `${m.unit} ${m.title}` : m.unit;
      const t3 = performance.now();
      console.debug(`Pluset: opened ${m.unit} in ${Math.round(t3 - t0)} ms (read ${Math.round(t1 - t0)}, lay out ${Math.round(t2 - t1)}, images ${Math.round(t3 - t2)}: ${visible.length} on screen)`);
    } catch (e) {
      if (ticket !== opening) return;
      viewer.replaceChildren(h('p', { class: 'status', 'data-tone': 'error' }, `Couldn't open this item: ${errorMessage(e)}`));
    }
  }

  /* ---------- Practice and study tools ---------- */

  function updateButtons() {
    saveTicked(); // called after every change to the ticks
    const n = selected.size;
    startPracticeBtn.disabled = n === 0;
    setTip(startPracticeBtn, n ? `Practice ${plural(n, 'item')}` : 'Practice the ticked items (tick some first)');
    if (!ai) return;
    generateAiBtn.disabled = n === 0;
    summarizeBtn.disabled = n === 0;
    setTip(generateAiBtn, n ? `Generate AI problems for ${plural(n, 'item')}` : 'Generate AI problems for the ticked items (tick some first)');
    setTip(summarizeBtn, n ? `Summarize ${plural(n, 'item')}` : 'Summarize the ticked items (tick some first)');
    if (cheatSheet?.el.isConnected) cheatSheet.panel.refreshSections();
  }

  async function selectedSections(): Promise<Section[]> {
    if (!space) return [];
    const metas = (await listUnits(space.id)).filter((m) => selected.has(m.unit));
    const sections: Section[] = [];
    for (const m of metas) {
      try {
        const s = await loadUnit(m.space, m.unit);
        if (s) sections.push(s);
      } catch {
        /* skip unreadable units */
      }
    }
    return sections;
  }

  async function startPractice() {
    if (!space) return;
    const sections = await selectedSections();
    const problems = ai && includeAiBox.checked && (await ai.enabled()) ? await ai.listProblems(space.id) : [];
    const el = viewerPanel();
    markOpen();
    await runSession(
      el,
      sections,
      orderSelect.value as SessionOrder,
      () => {
        showEmpty();
        markOpen();
      },
      problems,
    );
  }
  startPracticeBtn.addEventListener('click', () => void startPractice());

  async function generate(count: number) {
    if (!ai) return;
    const sections = await selectedSections();
    const el = aiPanel();
    markOpen();
    generateAiBtn.disabled = true;
    try {
      await ai.runGeneration(el, sections, count);
    } finally {
      updateButtons();
    }
  }
  generateAiBtn.addEventListener('click', () => void generate(Number(genCountSelect.value)));

  async function summarize() {
    if (!ai) return;
    const sections = await selectedSections();
    const el = aiPanel();
    markOpen();
    await ai.runSummaries(el, sections);
  }
  summarizeBtn.addEventListener('click', () => void summarize());

  function showGrades(): boolean {
    if (!space || !opts.grades?.available(space)) return false;
    const el = viewerPanel();
    markOpen();
    opts.grades.mount(el, space);
    return true;
  }
  classGradesBtn.addEventListener('click', () => void showGrades());

  function openCheatSheet(preset?: CheatSheetPreset) {
    if (!space || !ai) return;
    const el = aiPanel();
    markOpen();
    cheatSheet = { el, panel: ai.mountCheatSheet(el, space.id, selectedSections, preset) };
  }
  cheatSheetBtn.addEventListener('click', () => openCheatSheet());

  /* ---------- Side by side ---------- */

  /** Shows items next to each other, each column scrolling on its own. */
  async function showCompare(units: string[]) {
    if (!space) return;
    const sections = (await Promise.all(units.map((u) => loadUnit(space!.id, u).catch(() => null)))).filter((x): x is Section => x !== null);
    const el = viewerPanel();
    el.className = 'compare';
    el.append(...sections.map((sec) => h('div', { class: 'compare__col' }, renderSection(sec))));
    markOpen();
    topTitle.textContent = units.join(' · ');
  }

  /* ---------- The assistant ---------- */

  const agentDock = $('agent');
  const agentOpenBtn = $<HTMLButtonElement>('agent-open');
  let agentPanel: { focus(): void } | null = null;
  const metaOf = async (unit: string) => {
    const m = space ? (await listUnits(space.id)).find((u) => u.unit === unit) : undefined;
    if (!m) throw new Error(`There’s no item ${unit} in this class.`);
    return m;
  };
  const host: AgentHost = {
    currentClass: () => space,
    switchClass: (id) => switchClass(id),
    openItem: () => openUnit,
    ticked: () => [...selected],
    setTicked(units) {
      selected.clear();
      for (const u of units) selected.add(u);
      updateButtons();
      void refreshLibrary();
    },
    open: async (unit) => openSection(await metaOf(unit)),
    compare: (units) => showCompare(units),
    async playAnimation(unit, n) {
      await openSection(await metaOf(unit));
      if (openUnit !== unit) return `Couldn’t open ${unit}.`;
      const cards = [...viewer.querySelectorAll<HTMLElement>('.viewer-item .zy-card--animation')];
      const card = cards[n - 1];
      if (!card) return cards.length ? `${unit} has only ${cards.length} animation${cards.length === 1 ? '' : 's'}.` : `${unit} has no animations.`;
      card.scrollIntoView({ block: 'center' });
      const start = card.querySelector<HTMLButtonElement>('.scene-start');
      if (!start) return `Animation ${n} of ${unit} can’t be played here; its text description is shown instead.`;
      start.click();
      return `Playing animation ${n} of ${unit}.`;
    },
    showCheatSheet: (id) => openCheatSheet({ open: id }),
    cheatSheet: (instructions, pages) => openCheatSheet({ instructions, pages: pages || undefined, start: true }),
    summarize: () => void summarize(),
    generate: (count) => void generate(count),
    practice: () => void startPractice(),
    showGrades,
  };
  function setAgentOpen(open: boolean) {
    if (!ai) return;
    agentDock.hidden = !open;
    agentOpenBtn.hidden = open;
    if (open) {
      agentPanel ??= ai.mountAgent(agentDock, host, () => setAgentOpen(false));
      agentPanel.focus();
    } else agentOpenBtn.focus();
  }
  if (ai) agentOpenBtn.hidden = false;
  agentOpenBtn.addEventListener('click', () => setAgentOpen(true), on);

  /* ---------- Start ---------- */

  const stopImages = watchAssetImages(root);
  if (ai) {
    void ai.mountSettings($('ai-settings'));
    // "None" in AI settings hides every AI feature; an AI panel open in the viewer gives way to the last item read.
    ai.watchEnabled((isOn) => {
      shellEl.classList.toggle('ai-off', !isOn);
      if (!isOn && viewer.querySelector(':scope > .ai-only')) void showLastOpen();
    });
  }

  void (async () => {
    try {
      await opts.beforeStart?.(viewer);
    } catch (e) {
      viewer.replaceChildren(h('p', { class: 'status', 'data-tone': 'error' }, errorMessage(e)));
      return;
    }
    viewer.replaceChildren();
    await refreshClasses();
    await refreshLibrary();
    await showLastOpen();
    void syncQuietly();
  })();

  return {
    async refresh() {
      prefetched.clear(); // files changed: read them again
      const before = space?.id;
      await refreshClasses();
      await refreshLibrary();
      if (space?.id !== before) await showLastOpen();
    },
    syncQuietly,
    dispose() {
      listeners.abort();
      mathObserver?.disconnect();
      stopImages();
      if (savePositions !== undefined) writePositions();
    },
  };
}
