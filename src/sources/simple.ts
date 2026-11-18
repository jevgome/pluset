// Sources without automatic sync yet. Their settings are saved now (so the class
// remembers where its notes live, and automatic sync can use them once built);
// meanwhile their content comes in through Add files.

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

const planned = (kind: string, label: string, description: string, fields: FieldSpec[]): SourceAdapter<Record<string, string>> => ({
  kind,
  label,
  description,
  status: 'planned',
  choosable: true,
  defaults: () => Object.fromEntries(fields.map((f) => [f.key, ''])),
  form: fieldsForm(fields, `Automatic sync from ${label} is coming in a later update. Save where the notes are now; until then, add them with “Add files”.`),
  summary: (c) => fields.map((f) => c[f.key]).filter(Boolean).join(' · ') || 'not connected yet',
  sync: async () => ({ added: 0, updated: 0, failed: [], message: `Automatic sync from ${label} isn’t available yet. Use “Add files” to bring the notes in for now.` }),
});

export const onenoteAdapter = planned('onenote', 'OneNote', 'A OneNote notebook (class notebook or your own), opened with your UConn account.', [
  { key: 'notebookUrl', label: 'Notebook link (optional)', placeholder: 'Paste the notebook or section link from OneNote for the web' },
]);

export const markdownAdapter = planned('markdown', 'Folder of markdown files', 'Notes as .md files in a folder on your computer (e.g. an Obsidian vault).', [
  { key: 'folder', label: 'Folder path (optional)', placeholder: 'e.g. C:\\Users\\me\\Notes\\ME2250 or /home/me/notes/me2250' },
]);

export const huskyctAdapter = planned('huskyct', 'HuskyCT slides', 'Lecture slides (PDF or PowerPoint) posted on HuskyCT.', [
  { key: 'courseUrl', label: 'Course link (optional)', placeholder: 'Paste the HuskyCT course page link' },
]);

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
