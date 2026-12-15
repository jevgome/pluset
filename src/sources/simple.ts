// Sources without automatic sync: "Something else" (its description is saved with the class, so
// automatic collection can be added for it later) and the files added by hand.

import { h } from '../app/dom';
import type { SourceAdapter } from './types';

interface FieldSpec {
  key: string;
  label: string;
  placeholder: string;
  multiline?: boolean;
}

function fieldsForm(fields: FieldSpec[], note: string) {
  return (config: Record<string, string>, onChange: (c: Record<string, string>) => void) => {
    const c = { ...config };
    return h(
      'div',
      { class: 'src-form' },
      h('p', { class: 'hint' }, note),
      ...fields.map((f) => {
        const input = h(f.multiline ? 'textarea' : 'input', { placeholder: f.placeholder, spellcheck: 'false', ...(f.multiline ? { rows: '3' } : { type: 'text' }) }) as HTMLInputElement;
        input.value = c[f.key] ?? '';
        input.addEventListener('input', () => {
          c[f.key] = input.value.trim();
          onChange({ ...c });
        });
        return h('label', { class: 'field' }, h('span', {}, f.label), input);
      }),
    );
  };
}

export const customAdapter: SourceAdapter<Record<string, string>> = {
  kind: 'custom',
  label: 'Something else',
  description: 'Stored some other way. Describe it, and add the content as files for now.',
  status: 'manual',
  choosable: true,
  defaults: () => ({ description: '', link: '' }),
  form: fieldsForm(
    [
      { key: 'description', label: 'Where are the notes, and in what form?', placeholder: 'e.g. “Weekly PDFs emailed by the TA”, “Google Slides shared in Teams”, “handwritten notes I scan”', multiline: true },
      { key: 'link', label: 'Link (optional)', placeholder: 'https://…' },
    ],
    'Pluset saves this description with the class so automatic collection can be added for it later. For now, bring the notes in with “Add files” (PDF, PowerPoint, Word, markdown, text or images).',
  ),
  summary: (c) => c.description || 'custom source',
  sync: async () => ({ added: 0, updated: 0, failed: [], message: 'This source isn’t collected automatically yet. Use “Add files” to bring its notes in.' }),
};

export const filesAdapter: SourceAdapter<Record<string, string>> = {
  kind: 'files',
  label: 'Added files',
  description: 'Files and text you added by hand.',
  status: 'manual',
  choosable: false,
  defaults: () => ({}),
  form: () => h('p', { class: 'hint' }, 'Files you add with “Add files” are kept here. Adding a file with the same name again replaces it.'),
  summary: () => 'uploaded by hand',
};
