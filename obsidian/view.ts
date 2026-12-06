// The Pluset view in Obsidian: pick a class, browse its library, read an item. Same layout and
// rendering as the extension's app (src/app/), reading Pluset's folder in this vault.

import { ItemView, type WorkspaceLeaf } from 'obsidian';
import { readyImages, watchAssetImages } from '../src/core/assets';
import { titleAddsToLabel } from '../src/core/model';
import { prefs } from '../src/core/prefs';
import { getCurrentSpaceId, listSpaces, setCurrentSpaceId, type Space } from '../src/core/spaces';
import { listUnits, loadUnit, type UnitMeta } from '../src/core/storage';
import { h } from '../src/app/dom';
import { startPager } from '../src/app/pager';
import { renderSection } from '../src/app/render';

export const VIEW_TYPE = 'pluset-view';

const LAST_OPEN_KEY = 'lastOpen';
const POSITIONS_KEY = 'positions';
/** Reading positions kept (the most recent ones). */
const MAX_POSITIONS = 300;

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export class PlusetView extends ItemView {
  private classSelect!: HTMLSelectElement;
  private libraryEl!: HTMLElement;
  private viewer!: HTMLElement;
  private space: Space | null = null;
  private openUnit: string | null = null;
  /** The open item's key while its reading position is tracked. */
  private positionKey: string | null = null;
  private positions: Record<string, number> = {};
  private lastOpen: Record<string, string> = {};
  /** Counts openings, so a slow one that's overtaken by the next is dropped. */
  private opening = 0;
  private stopImages: (() => void) | null = null;
  private savePositionsSoon: number | null = null;

  constructor(leaf: WorkspaceLeaf) {
    super(leaf);
  }

  override getViewType() {
    return VIEW_TYPE;
  }

  override getDisplayText() {
    return 'Pluset';
  }

  override getIcon() {
    return 'graduation-cap';
  }

  override async onOpen() {
    const root = this.contentEl;
    root.empty();
    root.addClass('pluset-view');

    this.classSelect = h('select', { class: 'class-select', 'aria-label': 'Class' }) as HTMLSelectElement;
    this.classSelect.addEventListener('change', () => void this.chooseClass(this.classSelect.value));
    this.libraryEl = h('div', { class: 'library' });
    this.viewer = h('main', { class: 'viewer' });
    this.viewer.addEventListener('scroll', () => this.trackPosition(), { passive: true });

    root.append(
      h(
        'div',
        { class: 'layout' },
        h(
          'aside',
          { class: 'sidebar' },
          h('section', { class: 'panel' }, h('h2', {}, 'Class'), this.classSelect),
          h('section', { class: 'panel panel--grow' }, h('h2', {}, 'Library'), this.libraryEl),
        ),
        this.viewer,
      ),
    );
    this.stopImages = watchAssetImages(root);

    this.positions = (await prefs().get<Record<string, number>>(POSITIONS_KEY)) ?? {};
    this.lastOpen = (await prefs().get<Record<string, string>>(LAST_OPEN_KEY)) ?? {};
    await this.refresh();
    await this.showLastOpen();
  }

  override async onClose() {
    this.stopImages?.();
    this.flushPositions();
  }

  /** Re-reads the classes and the library (Pluset's files changed: a sync, or another device). */
  async refresh(): Promise<void> {
    const spaces = await listSpaces();
    const current = await getCurrentSpaceId();
    this.space = spaces.find((s) => s.id === current) ?? null;
    this.classSelect.replaceChildren(...spaces.map((s) => h('option', { value: s.id }, s.name)));
    this.classSelect.value = this.space?.id ?? '';
    this.classSelect.disabled = spaces.length === 0;
    await this.refreshLibrary();
    if (!spaces.length) this.showEmpty('No classes yet. For now, set up classes and sync their sources in the Pluset browser extension; they show here as soon as they’re in the vault.');
  }

  private async chooseClass(id: string) {
    await setCurrentSpaceId(id);
    this.openUnit = null;
    await this.refresh();
    await this.showLastOpen();
  }

  private async refreshLibrary() {
    const space = this.space;
    if (!space) return void this.libraryEl.replaceChildren();
    const units = await listUnits(space.id);
    if (space !== this.space) return; // another class was picked meanwhile
    if (!units.length) return void this.libraryEl.replaceChildren(h('p', { class: 'hint' }, 'Nothing here yet.'));

    const bySource = new Map<string, UnitMeta[]>();
    for (const u of units) bySource.set(u.source, [...(bySource.get(u.source) ?? []), u]);
    const out: Node[] = [];
    for (const [sourceId, metas] of bySource) {
      const name = space.sources.find((s) => s.id === sourceId)?.name ?? 'Other';
      const list = h('ul', { class: 'library__list' });
      for (const m of metas) {
        const showTitle = titleAddsToLabel(m.unit, m.title);
        const open = h(
          'button',
          { type: 'button', class: 'library__open', title: `${m.unit}${showTitle ? ` ${m.title}` : ''}` },
          h('span', { class: 'library__num' }, m.unit),
          showTitle ? ` ${m.title}` : '',
        );
        if (m.unit === this.openUnit) open.setAttribute('aria-current', 'true');
        open.addEventListener('click', () => void this.openSection(m));
        list.append(h('li', {}, open));
      }
      out.push(h('p', { class: 'library__book' }, name), list);
    }
    // Swapped in one go, so the sidebar keeps its scroll position.
    const sidebar = this.libraryEl.closest<HTMLElement>('.sidebar');
    const top = sidebar?.scrollTop ?? 0;
    this.libraryEl.replaceChildren(...out);
    if (sidebar) sidebar.scrollTop = top;
  }

  private showEmpty(text = 'Pick an item from the library to read it.') {
    this.positionKey = null;
    this.openUnit = null;
    this.viewer.replaceChildren(h('p', { class: 'empty' }, text));
  }

  private async showLastOpen() {
    const unit = this.space ? this.lastOpen[this.space.id] : undefined;
    const meta = unit && this.space ? (await listUnits(this.space.id)).find((m) => m.unit === unit) : undefined;
    if (meta) await this.openSection(meta);
    else if (this.space) this.showEmpty();
  }

  private async openSection(m: UnitMeta) {
    const ticket = ++this.opening;
    try {
      const section = await loadUnit(m.space, m.unit);
      if (!section) throw new Error('It’s missing from the vault.');
      const key = `${m.space}/${m.unit}`;
      const top = this.positions[key] ?? 0;
      const part = renderSection(section);
      // Get the first images ready before showing it, so it appears whole instead of flickering.
      const staging = h('div', { class: 'viewer-staging', 'aria-hidden': 'true' }, part);
      this.viewer.append(staging);
      await readyImages([...staging.querySelectorAll('img')].slice(0, 8));
      staging.remove();
      if (ticket !== this.opening) return;
      this.positionKey = null;
      this.openUnit = m.unit;
      this.lastOpen[m.space] = m.unit;
      void prefs().set(LAST_OPEN_KEY, this.lastOpen);
      this.viewer.replaceChildren(part);
      this.viewer.scrollTop = top;
      startPager(part, this.viewer);
      this.positionKey = key;
    } catch (e) {
      if (ticket !== this.opening) return;
      this.viewer.replaceChildren(h('p', { class: 'status', 'data-tone': 'error' }, `Couldn’t open this item: ${message(e)}`));
    }
    await this.refreshLibrary();
  }

  private trackPosition() {
    if (!this.positionKey) return;
    delete this.positions[this.positionKey]; // re-added last: the most recent ones are kept
    this.positions[this.positionKey] = Math.round(this.viewer.scrollTop);
    if (this.savePositionsSoon === null) this.savePositionsSoon = window.setTimeout(() => this.flushPositions(), 1000);
  }

  private flushPositions() {
    if (this.savePositionsSoon !== null) window.clearTimeout(this.savePositionsSoon);
    this.savePositionsSoon = null;
    const keys = Object.keys(this.positions);
    for (const k of keys.slice(0, Math.max(0, keys.length - MAX_POSITIONS))) delete this.positions[k];
    void prefs().set(POSITIONS_KEY, this.positions);
  }
}
