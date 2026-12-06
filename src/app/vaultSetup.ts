// Before anything else: Pluset keeps its data in your Obsidian vault (<vault>/Pluset/), so it needs
// to know where the vault is, and moves what it kept in the browser there, once.

import { VaultError } from '../core/helperStore';
import { vaultStore } from '../core/extensionStore';
import { hasDataToMove, moveBrowserDataToVault } from '../core/vaultMigration';
import { h } from './render';

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Shows what's needed in `el` until the vault is ready; resolves then. */
export async function ensureVault(el: HTMLElement): Promise<void> {
  document.body.classList.add('vault-pending');
  try {
    for (;;) {
      let path: string | null;
      try {
        path = await vaultStore.getVaultPath();
      } catch (e) {
        await problem(el, e instanceof VaultError && e.kind === 'helper' ? `Pluset needs its helper to reach your Obsidian vault. ${message(e)}` : message(e));
        continue;
      }
      if (!path) {
        await askForVault(el);
        continue;
      }
      if (await hasDataToMove()) {
        try {
          await moveData(el, path);
        } catch (e) {
          await problem(el, `Couldn’t move your data into the vault: ${message(e)} Nothing was lost: it’s still in the browser.`);
          continue;
        }
      }
      return;
    }
  } finally {
    document.body.classList.remove('vault-pending');
  }
}

/** Shows an error with a Try again button; resolves when it's clicked. */
function problem(el: HTMLElement, text: string): Promise<void> {
  return new Promise((resolve) => {
    const retry = h('button', { type: 'button' }, 'Try again') as HTMLButtonElement;
    retry.addEventListener('click', () => resolve());
    el.replaceChildren(h('div', { class: 'vault-setup' }, h('h2', {}, 'Can’t open your Pluset data'), h('p', { class: 'status', 'data-tone': 'error' }, text), retry));
  });
}

/** Asks for the vault's path until a valid one is saved. */
function askForVault(el: HTMLElement): Promise<void> {
  return new Promise((resolve) => {
    const input = h('input', { type: 'text', placeholder: 'C:\\Users\\you\\Documents\\My Vault', autocomplete: 'off', spellcheck: 'false' }) as HTMLInputElement;
    const status = h('p', { class: 'status', role: 'status' });
    const save = h('button', { type: 'submit' }, 'Use this vault') as HTMLButtonElement;
    const form = h(
      'form',
      { class: 'vault-setup' },
      h('h2', {}, 'Where’s your Obsidian vault?'),
      h(
        'p',
        { class: 'hint' },
        'Pluset keeps your classes, notes and practice history in a folder called “Pluset” inside your vault, so they sync with the vault and show in Obsidian. Paste the vault’s full path: in Obsidian, right-click any file → “Show in system explorer”, then copy the path of the vault’s top folder.',
      ),
      h('label', { class: 'field' }, h('span', {}, 'Vault folder'), input),
      save,
      status,
    ) as HTMLFormElement;
    form.addEventListener('submit', (ev) => {
      ev.preventDefault();
      save.disabled = true;
      status.removeAttribute('data-tone');
      status.textContent = 'Checking…';
      vaultStore.setVaultPath(input.value).then(
        () => resolve(),
        (e) => {
          save.disabled = false;
          status.dataset.tone = 'error';
          status.textContent = message(e);
        },
      );
    });
    el.replaceChildren(form);
    input.focus();
  });
}

async function moveData(el: HTMLElement, path: string): Promise<void> {
  const status = h('p', { class: 'status', role: 'status' }, 'Starting…');
  const bar = h('progress', { max: '1', value: '0' }) as HTMLProgressElement;
  el.replaceChildren(
    h(
      'div',
      { class: 'vault-setup' },
      h('h2', {}, 'Moving your data into the vault'),
      h('p', { class: 'hint' }, `Copying your classes from the browser into ${path}. This happens once.`),
      bar,
      status,
    ),
  );
  await moveBrowserDataToVault(vaultStore, path, (p) => {
    bar.max = Math.max(1, p.total);
    bar.value = p.done;
    status.textContent = p.what;
  });
}
