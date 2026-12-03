// zyBooks source: captures the chosen sections of a book with the student's zyBooks login.

import { parseSectionSpec, SectionSpecError } from '../core/sectionSpec';
import { NotFoundError, AuthError } from '../zybooks/api';
import { findZySession } from '../zybooks/session';
import { h } from '../app/dom';
import { captureZySection, type ZyConfig } from './zybooksCapture';
import type { SourceAdapter, SyncResult } from './types';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export const zybooksAdapter: SourceAdapter<ZyConfig> = {
  kind: 'zybooks',
  label: 'zyBooks',
  description: 'An interactive zyBooks textbook. Sections are captured with your zyBooks login.',
  status: 'auto',
  choosable: true,
  defaults: () => ({ book: '', spec: '' }),
  summary: (c) => [c.book || 'no book code yet', c.spec && `sections ${c.spec}`].filter(Boolean).join(' · '),

  form(config, onChange) {
    let c = { ...config };
    const book = h('input', { type: 'text', placeholder: 'e.g. UCONNME2250VivonaFall2026', spellcheck: 'false', autocomplete: 'off' }) as HTMLInputElement;
    book.value = c.book;
    const spec = h('input', { type: 'text', placeholder: '8.5, 8.1-8.4, or 8 for a whole chapter', spellcheck: 'false', autocomplete: 'off' }) as HTMLInputElement;
    spec.value = c.spec;
    const status = h('p', { class: 'status' });
    const fill = h('button', { type: 'button', class: 'secondary' }, 'Fill in from my open zyBooks tab') as HTMLButtonElement;
    const set = () => {
      c = { book: book.value.trim(), spec: spec.value.trim() };
      onChange(c);
    };
    book.addEventListener('input', set);
    spec.addEventListener('input', set);
    fill.addEventListener('click', async () => {
      status.textContent = 'Looking for a zyBooks tab…';
      status.dataset.tone = 'info';
      try {
        const s = await findZySession();
        if (s.book) book.value = s.book;
        set();
        status.textContent = s.book ? `Found ${s.book}.` : 'Found a zyBooks tab, but no book is open in it.';
        status.dataset.tone = s.book ? 'ok' : 'error';
      } catch (e) {
        status.textContent = message(e);
        status.dataset.tone = 'error';
      }
    });
    return h(
      'div',
      { class: 'src-form' },
      h('p', { class: 'hint' }, 'Log into zyBooks in another tab and open your book, then fill in the book code from it.'),
      h('label', { class: 'field' }, h('span', {}, 'Book code'), book),
      fill,
      status,
      h('label', { class: 'field' }, h('span', {}, 'Sections to capture'), spec),
    );
  },

  async sync({ space, source, onProgress, signal }): Promise<SyncResult> {
    const { book, spec } = source.config;
    if (!book) return { added: 0, updated: 0, failed: [], message: 'Add the book code in this source’s settings first.', needsSetup: true };
    let requests;
    try {
      requests = parseSectionSpec(spec);
    } catch (e) {
      return { added: 0, updated: 0, failed: [], message: e instanceof SectionSpecError ? e.message : message(e), needsSetup: true };
    }
    if (!requests.length) return { added: 0, updated: 0, failed: [], message: 'Choose which sections to capture under “Sections to capture” (e.g. 8.1-8.4, or 8 for a whole chapter).', needsSetup: true };

    onProgress('Looking for your zyBooks login…');
    const tokens = await findZySession().then((s) => s.tokens, () => [] as string[]);
    const res: SyncResult = { added: 0, updated: 0, failed: [] };
    const one = async (ch: number, sec: number) => {
      const { meta } = await captureZySection(space.id, source.id, book, ch, sec, tokens);
      res.added++;
      onProgress(`✓ ${meta.unit} ${meta.title}`);
      await sleep(250);
    };
    for (const r of requests) {
      if (signal.aborted) break;
      if (r.kind === 'section') {
        try {
          await one(r.chapter, r.section);
        } catch (e) {
          res.failed.push(`${r.chapter}.${r.section}: ${e instanceof NotFoundError ? 'no such section' : message(e)}`);
          if (e instanceof AuthError) break;
        }
        continue;
      }
      // Whole chapter: walk sections until zyBooks stops returning them.
      for (let sec = 1; sec <= 60 && !signal.aborted; sec++) {
        try {
          await one(r.chapter, sec);
        } catch (e) {
          if (sec > 1 && (e instanceof NotFoundError || e instanceof AuthError)) break;
          res.failed.push(`${r.chapter}.${sec}: ${e instanceof NotFoundError ? 'chapter not found' : message(e)}`);
          break;
        }
      }
    }
    return res;
  },
};
