// "Add files": drop or pick files (PDF, PowerPoint, Word, markdown, text, images), or
// paste text, to add them to the current class.

import type { Space } from '../core/spaces';
import { FILE_ACCEPT } from '../sources/fileUnits';
import { importFiles, importText, type ImportResult } from '../sources/importFiles';
import { h } from './dom';

export function openAddFiles(panel: HTMLElement, space: Space, onDone: (units: string[]) => void): void {
  const input = h('input', { type: 'file', accept: FILE_ACCEPT, multiple: '' }) as HTMLInputElement;
  const drop = h('label', { class: 'drop' }, input, h('strong', {}, 'Choose files or drop them here'), h('span', { class: 'zy-muted' }, 'PDF, PowerPoint (.pptx), Word (.docx), markdown, text or images. Each file becomes one item in the library.'));
  const paste = h('textarea', { rows: '6', placeholder: 'Or paste notes here (markdown and LaTeX math work)…' }) as HTMLTextAreaElement;
  const pasteName = h('input', { type: 'text', placeholder: 'Name for the pasted notes', autocomplete: 'off' }) as HTMLInputElement;
  const pasteBtn = h('button', { type: 'button', class: 'secondary' }, 'Add pasted notes') as HTMLButtonElement;
  const log = h('ol', { class: 'zy-gen__steps' });
  const status = h('div');

  const report = (r: ImportResult) => {
    status.replaceChildren(
      h(
        'p',
        { class: 'status', 'data-tone': r.failed.length ? 'error' : 'ok' },
        [r.added.length && `Added ${r.added.join(', ')}.`, r.replaced.length && `Replaced ${r.replaced.join(', ')}.`].filter(Boolean).join(' ') || 'Nothing was added.',
      ),
      ...r.failed.map((f) => h('p', { class: 'status', 'data-tone': 'error' }, f)),
    );
    onDone([...r.added, ...r.replaced]);
  };

  const run = async (files: File[]) => {
    if (!files.length) return;
    input.disabled = true;
    log.replaceChildren();
    status.replaceChildren();
    const step = (m: string) => {
      const last = log.lastElementChild;
      if (last && m.split(':')[0] === last.textContent?.split(':')[0] && m.includes(':')) last.textContent = m;
      else log.append(h('li', {}, m));
    };
    try {
      report(await importFiles(space, files, step));
    } finally {
      input.disabled = false;
      input.value = '';
    }
  };

  input.addEventListener('change', () => void run([...(input.files ?? [])]));
  drop.addEventListener('dragover', (e) => {
    e.preventDefault();
    drop.classList.add('drop--over');
  });
  drop.addEventListener('dragleave', () => drop.classList.remove('drop--over'));
  drop.addEventListener('drop', (e) => {
    e.preventDefault();
    drop.classList.remove('drop--over');
    void run([...(e.dataTransfer?.files ?? [])]);
  });
  pasteBtn.addEventListener('click', async () => {
    if (!paste.value.trim()) return;
    pasteBtn.disabled = true;
    try {
      report(await importText(space, paste.value, pasteName.value));
      paste.value = '';
      pasteName.value = '';
    } finally {
      pasteBtn.disabled = false;
    }
  });

  panel.replaceChildren(
    h(
      'section',
      { class: 'zy-gen wiz' },
      h('h3', {}, `Add files to ${space.name}`),
      drop,
      log,
      status,
      h('div', { class: 'field' }, pasteName, paste, h('div', { class: 'cs-actions' }, pasteBtn)),
    ),
  );
}
