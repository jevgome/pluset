// Creating a class, and adding sources to one: "How are this class's notes stored?"
// with every source kind as a choice (Something else is always offered), then each
// chosen kind's setup form. Nothing is assumed about where a class's notes live.

import { newId, saveSpace, updateSpace, type SourceConfig, type Space } from '../core/spaces';
import type { SourceAdapter } from '../sources/types';
import { h } from './dom';

const STATUS_NOTE: Record<SourceAdapter['status'], string> = {
  auto: 'Collected automatically',
  planned: 'Automatic sync coming soon · add files meanwhile',
  manual: 'Add its notes as files',
};

/** Choice cards + a setup form for each chosen kind. Returns the element and a getter for the configured sources. */
function sourceChooser(choosableAdapters: () => SourceAdapter[]): { el: HTMLElement; chosen: () => SourceConfig[] } {
  const configs = new Map<string, Record<string, unknown>>();
  const forms = h('div', { class: 'wiz-forms' });
  const cards = h('div', { class: 'wiz-cards', role: 'group', 'aria-label': 'Where the notes are stored' });
  const order: string[] = [];

  const renderForms = () => {
    forms.replaceChildren(
      ...order.map((kind) => {
        const a = choosableAdapters().find((x) => x.kind === kind)!;
        return h('fieldset', { class: 'wiz-form' }, h('legend', {}, a.label), a.form(configs.get(kind) as never, (c) => configs.set(kind, c as Record<string, unknown>)));
      }),
    );
  };

  for (const a of choosableAdapters()) {
    const box = h('input', { type: 'checkbox', value: a.kind }) as HTMLInputElement;
    box.addEventListener('change', () => {
      if (box.checked) {
        configs.set(a.kind, a.defaults() as Record<string, unknown>);
        order.push(a.kind);
      } else {
        configs.delete(a.kind);
        order.splice(order.indexOf(a.kind), 1);
      }
      renderForms();
    });
    cards.append(
      h(
        'label',
        { class: `wiz-card${a.kind === 'custom' ? ' wiz-card--custom' : ''}` },
        box,
        h('span', { class: 'wiz-card__body' }, h('strong', {}, a.label), h('span', { class: 'wiz-card__desc' }, a.description), h('span', { class: `wiz-card__status wiz-card__status--${a.status}` }, STATUS_NOTE[a.status])),
      ),
    );
  }

  return {
    el: h('div', {}, cards, forms),
    chosen: () =>
      order.map((kind) => {
        const a = choosableAdapters().find((x) => x.kind === kind)!;
        return { id: newId(kind), kind, name: a.label, config: configs.get(kind) ?? {}, lastSync: null };
      }),
  };
}

/**
 * The class and source forms, offering `choosable` source kinds (the extension and the Obsidian
 * plugin each have their own).
 */
export function sourceWizards(choosable: () => SourceAdapter[]) {
  return {
    openClassWizard: (panel: HTMLElement, onCreated: (space: Space) => void, onCancel?: () => void) => openClassWizard(choosable, panel, onCreated, onCancel),
    openAddSource: (panel: HTMLElement, space: Space, onSaved: (space: Space) => void, onCancel: () => void) => openAddSource(choosable, panel, space, onSaved, onCancel),
    openEditSource,
  };
}

/** The "New class" form in `panel`. Calls onCreated with the saved class. */
function openClassWizard(choosable: () => SourceAdapter[], panel: HTMLElement, onCreated: (space: Space) => void, onCancel?: () => void): void {
  const name = h('input', { type: 'text', placeholder: 'e.g. ME 2250 Fluid Mechanics', autocomplete: 'off' }) as HTMLInputElement;
  const chooser = sourceChooser(choosable);
  const status = h('p', { class: 'status', role: 'status' });
  const create = h('button', { type: 'button' }, 'Create class') as HTMLButtonElement;
  const cancel = onCancel ? (h('button', { type: 'button', class: 'secondary' }, 'Cancel') as HTMLButtonElement) : null;
  cancel?.addEventListener('click', onCancel!);

  create.addEventListener('click', async () => {
    const sources = chooser.chosen();
    if (!name.value.trim()) {
      status.textContent = 'Give the class a name.';
      status.dataset.tone = 'error';
      name.focus();
      return;
    }
    if (!sources.length) {
      status.textContent = 'Choose how this class’s notes are stored (pick “Something else” if it isn’t listed).';
      status.dataset.tone = 'error';
      return;
    }
    create.disabled = true;
    const space: Space = { id: newId('class'), name: name.value.trim(), createdAt: new Date().toISOString(), sources };
    await saveSpace(space);
    onCreated(space);
  });

  panel.replaceChildren(
    h(
      'section',
      { class: 'zy-gen wiz' },
      h('h3', {}, 'New class'),
      h('label', { class: 'field' }, h('span', {}, 'Class name'), name),
      h('div', { class: 'field' }, h('span', {}, 'How are this class’s notes stored? Pick every place it uses.'), chooser.el),
      status,
      h('div', { class: 'cs-actions' }, create, cancel),
    ),
  );
  name.focus();
}

/** "Add source" for an existing class. */
function openAddSource(choosable: () => SourceAdapter[], panel: HTMLElement, space: Space, onSaved: (space: Space) => void, onCancel: () => void): void {
  const chooser = sourceChooser(choosable);
  const status = h('p', { class: 'status', role: 'status' });
  const save = h('button', { type: 'button' }, 'Add') as HTMLButtonElement;
  const cancel = h('button', { type: 'button', class: 'secondary' }, 'Cancel') as HTMLButtonElement;
  cancel.addEventListener('click', onCancel);
  save.addEventListener('click', async () => {
    const sources = chooser.chosen();
    if (!sources.length) {
      status.textContent = 'Choose at least one (pick “Something else” if it isn’t listed).';
      status.dataset.tone = 'error';
      return;
    }
    save.disabled = true;
    const updated = await updateSpace(space.id, (s) => ({ ...s, sources: [...s.sources, ...sources] }));
    if (updated) onSaved(updated);
  });
  panel.replaceChildren(
    h(
      'section',
      { class: 'zy-gen wiz' },
      h('h3', {}, `Add a source to ${space.name}`),
      h('div', { class: 'field' }, h('span', {}, 'Where else are this class’s notes stored?'), chooser.el),
      status,
      h('div', { class: 'cs-actions' }, save, cancel),
    ),
  );
}

/** Edit one source's settings. */
function openEditSource(panel: HTMLElement, space: Space, source: SourceConfig, adapter: SourceAdapter, onSaved: (space: Space) => void, onCancel: () => void): void {
  let config = { ...source.config };
  const save = h('button', { type: 'button' }, 'Save') as HTMLButtonElement;
  const cancel = h('button', { type: 'button', class: 'secondary' }, 'Cancel') as HTMLButtonElement;
  cancel.addEventListener('click', onCancel);
  save.addEventListener('click', async () => {
    save.disabled = true;
    const updated = await updateSpace(space.id, (s) => ({ ...s, sources: s.sources.map((x) => (x.id === source.id ? { ...x, config } : x)) }));
    if (updated) onSaved(updated);
  });
  panel.replaceChildren(
    h(
      'section',
      { class: 'zy-gen wiz' },
      h('h3', {}, `${adapter.label} settings`),
      adapter.form(config as never, (c) => (config = c as Record<string, unknown>)),
      h('div', { class: 'cs-actions' }, save, cancel),
    ),
  );
}
