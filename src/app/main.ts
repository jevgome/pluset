import 'katex/dist/katex.min.css';
import './styles.css';
// Storage first: everything below keeps its data in the vault through it.
import '../core/extensionStore';

import { listAiProblems } from '../ai/store';
import { readyImages, watchAssetImages } from '../core/assets';
import { ensureMigrated } from '../core/migrate';
import { titleAddsToLabel, type Section } from '../core/model';
import type { SessionOrder } from '../core/progress';
import { getCurrentSpaceId, getSpace, listSpaces, setCurrentSpaceId, updateSpace, type SourceConfig, type Space } from '../core/spaces';
import { deleteUnit, listUnits, loadUnit, type UnitMeta } from '../core/storage';
import { aiEnabled, watchAiEnabled } from '../ai/enabled';
import { startAsk } from '../ask/overlay';
import { adapterFor } from '../sources';
import { openAddFiles } from './addFilesPanel';
import { runGeneration } from './aiGenerate';
import { aiSectionPanel } from './aiSectionPanel';
import { mountAiSettings } from './aiSettingsPanel';
import { mountCheatSheet, type CheatSheetPanel } from './cheatSheetPanel';
import { deleteClass, removeSource } from './classes';
import { openAddSource, openClassWizard, openEditSource } from './classWizard';
import { startPager } from './pager';
import { h, renderSection } from './render';
import { runSession } from './session';
import { runSummaries } from './summaryPanel';
import { ensureVault } from './vaultSetup';

const $ = <T extends HTMLElement>(id: string) => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing #${id}`);
  return el as T;
};

const classSelect = $<HTMLSelectElement>('class-select');
const classNewBtn = $<HTMLButtonElement>('class-new');
const classActions = $('class-actions');
const classRenameBtn = $<HTMLButtonElement>('class-rename');
const classDeleteBtn = $<HTMLButtonElement>('class-delete');
const sourcesPanel = $('sources-panel');
const sourcesEl = $('sources');
const addSourceBtn = $<HTMLButtonElement>('add-source');
const addFilesBtn = $<HTMLButtonElement>('add-files');
const syncLog = $('sync-log');
const libraryPanel = $('library-panel');
const libraryEl = $('library');
const viewer = $('viewer');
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
/** Units ticked in the library (labels within the current class). */
const selected = new Set<string>();
/** The open cheat sheet panel, told when the ticked items change. */
let cheatSheet: { panel: CheatSheetPanel; el: HTMLElement } | null = null;

const errorMessage = (e: unknown) => (e instanceof Error ? e.message : String(e));
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

function log(text: string, tone: 'ok' | 'error' | 'info' = 'info') {
  const li = h('li', {}, text);
  li.dataset.tone = tone;
  syncLog.append(li);
  li.scrollIntoView({ block: 'nearest' });
}

/** A fresh panel in the viewer (closing whatever was open there). */
/** A panel for an AI task (problems, summaries, a cheat sheet), hidden while AI is off. */
function aiPanel(): HTMLElement {
  const el = viewerPanel();
  el.classList.add('ai-only');
  return el;
}

function viewerPanel(): HTMLElement {
  openUnit = null;
  positionKey = null;
  viewer.scrollTop = 0;
  const el = h('div', { class: 'zy-section' });
  viewer.replaceChildren(el);
  return el;
}

function showEmpty() {
  openUnit = null;
  positionKey = null;
  viewer.replaceChildren(
    h(
      'div',
      { class: 'empty' },
      h('h2', {}, space ? space.name : 'Nothing open yet'),
      h('p', {}, space ? 'Sync a source or add files, then pick an item from the library.' : 'Create a class to get started.'),
    ),
  );
}

/* ---------- Classes ---------- */

async function refreshClasses() {
  const spaces = await listSpaces();
  const current = await getCurrentSpaceId();
  space = current ? await getSpace(current) : null;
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
  selected.clear();
  syncLog.replaceChildren();
  await refreshClasses();
  await refreshLibrary();
  await showLastOpen();
  void syncQuietly();
}

/** Syncs the sources that can sync without asking (a notes folder Chrome lets Pluset view), so edited notes show up on their own. */
let lastQuiet = 0;
async function syncQuietly() {
  if (!space) return;
  lastQuiet = Date.now();
  for (const src of space.sources) {
    const adapter = adapterFor(src.kind);
    if (src.lastSync && adapter.canSyncQuietly && (await adapter.canSyncQuietly(src.config as never))) await syncSource(src.id, true);
  }
}
// Coming back to the tab (e.g. after editing notes) checks again.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && Date.now() - lastQuiet > 15_000) void syncQuietly();
});

function welcome() {
  openClassWizard(viewerPanel(), (s) => void switchClass(s.id).then(() => afterCreate(s)));
}

/** After creating a class: sync the sources that sync automatically, and point at Add files for the rest. */
async function afterCreate(s: Space) {
  const auto = s.sources.filter((src) => adapterFor(src.kind).status === 'auto');
  const manual = s.sources.filter((src) => adapterFor(src.kind).status !== 'auto');
  for (const src of auto) await syncSource(src.id);
  if (manual.length) {
    openAddFiles(viewerPanel(), s, () => void refreshClasses().then(refreshLibrary));
    log(`${manual.map((m) => m.name).join(', ')}: add the notes with “Add files” for now.`);
  }
}

classSelect.addEventListener('change', () => void switchClass(classSelect.value));
classNewBtn.addEventListener('click', () =>
  openClassWizard(
    viewerPanel(),
    (s) => void switchClass(s.id).then(() => afterCreate(s)),
    () => showEmpty(),
  ),
);
classRenameBtn.addEventListener('click', async () => {
  if (!space) return;
  const name = prompt('Rename this class:', space.name)?.trim();
  if (!name) return;
  await updateSpace(space.id, (s) => ({ ...s, name }));
  await refreshClasses();
});
classDeleteBtn.addEventListener('click', async () => {
  if (!space) return;
  const n = (await listUnits(space.id)).length;
  if (!confirm(`Delete “${space.name}” and everything in it (${plural(n, 'item')}, its generated problems, summaries, cheat sheets and practice history)? This can’t be undone.`)) return;
  await deleteClass(space);
  await switchClass((await listSpaces())[0]?.id ?? null);
});

/* ---------- Sources ---------- */

/** Each automatically synced source's Sync button, to show while it syncs. */
const syncButtons = new Map<string, HTMLButtonElement>();

function renderSources() {
  sourcesEl.replaceChildren();
  syncButtons.clear();
  if (!space) return;
  if (!space.sources.length) sourcesEl.append(h('li', { class: 'hint' }, 'No sources yet.'));
  for (const src of space.sources) {
    const adapter = adapterFor(src.kind);
    const sync = h('button', { type: 'button', class: 'secondary sources__sync' }, adapter.status === 'auto' ? 'Sync' : 'Add files') as HTMLButtonElement;
    sync.addEventListener('click', () => (adapter.status === 'auto' ? void syncSource(src.id) : openAddFiles(viewerPanel(), space!, () => void refreshClasses().then(refreshLibrary))));
    if (adapter.status === 'auto') syncButtons.set(src.id, sync);
    const edit = h('button', { type: 'button', class: 'link-button' }, 'Settings');
    edit.addEventListener('click', () => editSource(src));
    const remove = h('button', { type: 'button', class: 'link-button link-button--danger' }, 'Remove');
    remove.addEventListener('click', async () => {
      const n = (await listUnits(space!.id)).filter((u) => u.source === src.id).length;
      if (!confirm(`Remove the ${src.name} source${n ? ` and its ${plural(n, 'item')}` : ''} from ${space!.name}?`)) return;
      await removeSource(space!, src.id);
      await refreshClasses();
      await refreshLibrary();
    });
    const when = src.lastSync ? `synced ${new Date(src.lastSync).toLocaleDateString()}` : adapter.status === 'planned' ? 'automatic sync coming soon' : '';
    sourcesEl.append(
      h(
        'li',
        { class: 'sources__item' },
        h('div', { class: 'sources__head' }, h('strong', {}, src.name), sync),
        h('div', { class: 'sources__summary' }, adapter.summary(src.config as never)),
        h('div', { class: 'sources__meta' }, when ? h('span', { class: 'zy-muted' }, when) : '', edit, remove),
      ),
    );
  }
  showSyncing();
}

/** Opens a source's settings; saving re-syncs a source that syncs automatically. */
function editSource(src: SourceConfig) {
  if (!space) return;
  const adapter = adapterFor(src.kind);
  openEditSource(viewerPanel(), space, src, adapter, () => void refreshClasses().then(() => (showEmpty(), adapter.status === 'auto' ? syncSource(src.id) : undefined)), showEmpty);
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
    button.textContent = busy ? 'Syncing…' : 'Sync';
    button.title = !busy ? '' : syncing!.shown ? 'Syncing now. Click to hide its progress.' : 'Syncing now. Click to see its progress.';
  }
}

/** Syncs one source. `quiet` (on its own, not clicked): says nothing unless something changed or failed. */
async function syncSource(sourceId: string, quiet = false) {
  if (!space) return;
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
  const src = space.sources.find((s) => s.id === sourceId);
  if (!src) return;
  const adapter = adapterFor(src.kind);
  if (!adapter.sync) return;
  const run = { sourceId, name: src.name, quiet, shown: !quiet, lines: [] as string[] };
  syncing = run;
  showSyncing();
  const say = (m: string) => {
    run.lines.push(m);
    if (run.shown) log(m);
  };
  if (!quiet) {
    syncLog.replaceChildren();
    log(`Syncing ${src.name}…`);
  }
  const controller = new AbortController();
  try {
    const res = await adapter.sync({ space, source: src as never, onProgress: say, signal: controller.signal });
    const changed = res.added + res.updated + (res.removed ?? 0);
    // Started on its own and never looked at: a word only if something changed or failed.
    const unseen = run.quiet && !run.shown;
    if (unseen && !changed && !res.failed.length) return;
    if (!run.shown) {
      // Its progress was hidden: just what changed, then the result.
      syncLog.replaceChildren();
      log(changed ? `${src.name} changed since last time:` : `Synced ${src.name}.`);
      run.lines.filter((m) => /^[✓↻−]/.test(m)).forEach((m) => log(m));
    }
    if (res.message) log(res.message, changed || res.unchanged ? 'info' : 'error');
    if (res.needsSetup && !unseen) editSource(src);
    for (const f of res.failed) log(`✗ ${f}`, 'error');
    if (changed || res.unchanged) {
      const parts = [res.added && `${res.added} new`, res.updated && `${res.updated} updated`, res.removed && `${res.removed} removed`, res.unchanged && `${res.unchanged} unchanged`].filter(Boolean);
      log(res.unchanged === undefined ? `Done: ${plural(res.added + res.updated, 'item')} synced.` : `Done: ${parts.join(', ')}.`, 'ok');
      await updateSpace(space.id, (s) => ({ ...s, sources: s.sources.map((x) => (x.id === src.id ? { ...x, lastSync: new Date().toISOString() } : x)) }));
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
  if (space) openAddSource(viewerPanel(), space, (s) => void refreshClasses().then(() => afterCreate({ ...s, sources: s.sources.slice(space!.sources.length) })), showEmpty);
});
addFilesBtn.addEventListener('click', () => {
  if (space) openAddFiles(viewerPanel(), space, () => void refreshClasses().then(refreshLibrary));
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

function libraryContent(space: Space, units: UnitMeta[]): Node[] {
  const out: Node[] = [];
  const present = new Set(units.map((u) => u.unit));
  for (const k of selected) if (!present.has(k)) selected.delete(k);
  updateButtons();
  if (!units.length) return [h('p', { class: 'hint' }, 'Nothing here yet. Sync a source or add files.')];
  const bySource = new Map<string, UnitMeta[]>();
  for (const u of units) bySource.set(u.source, [...(bySource.get(u.source) ?? []), u]);

  for (const [sourceId, metas] of bySource) {
    const name = space.sources.find((s) => s.id === sourceId)?.name ?? 'Other';
    const list = h('ul', { class: 'library__list' });
    const all = h('input', { type: 'checkbox', 'aria-label': `Select all of ${name}` }) as HTMLInputElement;
    const boxes: HTMLInputElement[] = [];
    const syncAll = () => {
      const n = metas.filter((m) => selected.has(m.unit)).length;
      all.checked = n === metas.length;
      all.indeterminate = n > 0 && n < metas.length;
    };
    all.addEventListener('change', () => {
      for (const m of metas) (all.checked ? selected.add(m.unit) : selected.delete(m.unit));
      for (const b of boxes) b.checked = all.checked;
      updateButtons();
    });
    for (const m of metas) {
      const box = h('input', { type: 'checkbox', 'aria-label': `Select ${m.unit}` }) as HTMLInputElement;
      box.checked = selected.has(m.unit);
      box.addEventListener('change', () => {
        if (box.checked) selected.add(m.unit);
        else selected.delete(m.unit);
        syncAll();
        updateButtons();
      });
      boxes.push(box);
      const showTitle = titleAddsToLabel(m.unit, m.title);
      const open = h('button', { type: 'button', class: 'library__open', title: `${m.unit}${showTitle ? ` ${m.title}` : ''}` }, h('span', { class: 'library__num' }, m.unit), showTitle ? ` ${m.title}` : '');
      if (m.unit === openUnit) open.setAttribute('aria-current', 'true');
      open.addEventListener('click', () => void openSection(m));
      const del = h('button', { type: 'button', class: 'library__delete', 'aria-label': `Delete ${m.unit}`, title: 'Delete' }, '×');
      del.addEventListener('click', async () => {
        if (!confirm(`Delete “${m.unit}” from ${space!.name}?`)) return;
        await deleteUnit(m.space, m.unit);
        if (m.unit === openUnit) showEmpty();
        if (lastOpen[m.space] === m.unit) rememberOpen(m.space, null);
        await refreshLibrary();
      });
      list.append(h('li', {}, box, open, del));
    }
    syncAll();
    out.push(h('label', { class: 'library__book' }, all, name), list);
  }
  return out;
}

/* ---------- Reading position ---------- */

// Where each item was scrolled to, so it reopens there (kept across reloads).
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
// Closing or reloading the tab right after scrolling still keeps the place.
window.addEventListener('pagehide', () => savePositions !== undefined && writePositions());

// The item open in each class, reopened when the tab is reloaded or the class is picked again.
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

let opening = 0;
async function openSection(m: UnitMeta) {
  const ticket = ++opening;
  try {
    const section = await loadUnit(m.space, m.unit);
    if (!section) throw new Error('It’s missing from storage.');
    const key = `${m.space}/${m.unit}`;
    const top = positions[key] ?? 0;
    // Lay it out unseen first, and get ready only the images that will be on screen at its
    // reading position (briefly), so it appears whole instead of flickering. The rest load after.
    const parts = [renderSection(section), aiSectionPanel(section)];
    const staging = h('div', { class: 'viewer-staging', 'aria-hidden': 'true' }, ...parts);
    const pad = getComputedStyle(viewer);
    staging.style.width = `${viewer.clientWidth - parseFloat(pad.paddingLeft) - parseFloat(pad.paddingRight)}px`;
    viewer.append(staging);
    const origin = staging.getBoundingClientRect().top - parseFloat(pad.paddingTop);
    const from = top - 200;
    const to = top + viewer.clientHeight + 200;
    const visible = [...staging.querySelectorAll<HTMLImageElement>('img')].filter((img) => {
      const r = img.getBoundingClientRect();
      return r.bottom - origin >= from && r.top - origin <= to;
    });
    await readyImages(visible.slice(0, 8));
    staging.remove();
    if (ticket !== opening) return; // another item was opened meanwhile
    positionKey = null;
    openUnit = m.unit;
    rememberOpen(m.space, m.unit);
    viewer.replaceChildren(...parts);
    viewer.scrollTop = top;
    startPager(parts[0]!, viewer);
    positionKey = key;
  } catch (e) {
    if (ticket !== opening) return;
    viewer.replaceChildren(h('p', { class: 'status', 'data-tone': 'error' }, `Couldn't open this item: ${errorMessage(e)}`));
  }
  await refreshLibrary();
}

/* ---------- Practice and study tools ---------- */

function updateButtons() {
  const n = selected.size;
  startPracticeBtn.disabled = n === 0;
  generateAiBtn.disabled = n === 0;
  summarizeBtn.disabled = n === 0;
  generateAiBtn.textContent = n ? `Generate AI problems for ${n}` : 'Generate AI problems';
  startPracticeBtn.textContent = n ? `Practice ${plural(n, 'item')}` : 'Practice selected';
  summarizeBtn.textContent = n ? `Summarize ${plural(n, 'item')}` : 'Summarize selected';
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

startPracticeBtn.addEventListener('click', async () => {
  if (!space) return;
  const sections = await selectedSections();
  const ai = includeAiBox.checked && (await aiEnabled()) ? await listAiProblems(space.id) : [];
  const el = viewerPanel();
  await refreshLibrary();
  await runSession(
    el,
    sections,
    orderSelect.value as SessionOrder,
    () => {
      showEmpty();
      void refreshLibrary();
    },
    ai,
  );
});

generateAiBtn.addEventListener('click', async () => {
  const sections = await selectedSections();
  const el = aiPanel();
  await refreshLibrary();
  generateAiBtn.disabled = true;
  try {
    await runGeneration(el, sections, Number(genCountSelect.value));
  } finally {
    updateButtons();
  }
});

summarizeBtn.addEventListener('click', async () => {
  const sections = await selectedSections();
  const el = aiPanel();
  await refreshLibrary();
  await runSummaries(el, sections);
});

cheatSheetBtn.addEventListener('click', async () => {
  if (!space) return;
  const el = aiPanel();
  await refreshLibrary();
  cheatSheet = { el, panel: mountCheatSheet(el, space.id, selectedSections) };
});

/* ---------- Start ---------- */

watchAssetImages();
void mountAiSettings($('ai-settings'));
// "None" in AI settings hides every AI feature; an AI panel open in the viewer gives way to the last item read.
watchAiEnabled((on) => {
  document.body.classList.toggle('ai-off', !on);
  if (!on && viewer.querySelector(':scope > .ai-only')) void showLastOpen();
});
startAsk({ tabId: async () => (await chrome.tabs.getCurrent())?.id });

void (async () => {
  try {
    await ensureMigrated();
  } catch (e) {
    viewer.replaceChildren(h('p', { class: 'status', 'data-tone': 'error' }, `Couldn’t update your saved data: ${errorMessage(e)}`));
    return;
  }
  await ensureVault(viewer);
  viewer.replaceChildren();
  await refreshClasses();
  await refreshLibrary();
  await showLastOpen();
  void syncQuietly();
})();
