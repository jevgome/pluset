// zyBooks source: captures a whole book, from its table of contents, with the student's zyBooks login.

import { AuthError, fetchBookChapters, lastAttempts, NotFoundError, type BookChapter } from '../zybooks/api';
import { findZySession, zyRequestsInTab } from '../zybooks/session';
import { h } from '../app/dom';
import { captureZySection, type ZyConfig } from './zybooksCapture';
import type { SourceAdapter, SyncResult } from './types';

/**
 * Where the zyBooks login comes from. In the browser: an open zyBooks tab. In Obsidian: a zyBooks
 * login of Pluset's own (obsidian/zybooksSession.ts), signed into once in a zyBooks window.
 */
export interface ZyLogin {
  /** The login tokens, and the tab they came from (the browser). Throws with what to do when there's none. */
  tokens(): Promise<{ tokens: string[]; tabId?: number }>;
  /** Shows a zyBooks window to sign in: whether the student did, and the book open in it then, if any. */
  signIn?(): Promise<{ signedIn: boolean; book: string | null }>;
}
let login: ZyLogin = { tokens: () => findZySession() };
export function useZyLogin(l: ZyLogin): void {
  login = l;
}

const MAX_CHAPTERS = 60;
const MAX_SECTIONS = 80;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * Why sections can't be captured, with what's needed to fix how Pluset asks for them: the
 * addresses the zyBooks page used for what it shows, and the fields of a section in the table of
 * contents (their names, and the values of the ones that look like IDs or numbers).
 */
async function cantFetchSections(tabId: number | undefined, sample: Record<string, unknown> | undefined): Promise<string> {
  const seen = tabId === undefined ? [] : await zyRequestsInTab(tabId).catch(() => [] as string[]);
  const fields = sample
    ? Object.entries(sample)
        .map(([k, v]) => (/id$|number|^id|code|guid/i.test(k) && (typeof v === 'string' || typeof v === 'number') ? `${k}=${v}` : k))
        .join(', ')
    : 'none';
  return [
    'zyBooks lists this book’s sections but won’t return them at the address Pluset asks for (each answers HTTP 404). zyBooks may have changed how its pages load sections.',
    seen.length
      ? `What the zyBooks page asked for: ${seen.slice(-25).join(' | ')}`
      : tabId === undefined
        ? ''
        : 'To see how zyBooks loads a section: open any section of the book in the zyBooks tab, reload that page, then sync again.',
    `A section’s fields in the table of contents: ${fields}.`,
  ]
    .filter(Boolean)
    .join(' ');
}

export const zybooksAdapter: SourceAdapter<ZyConfig> = {
  kind: 'zybooks',
  label: 'zyBooks',
  description: 'An interactive zyBooks textbook. Sections are captured with your zyBooks login.',
  status: 'auto',
  choosable: true,
  defaults: () => ({ book: '' }),
  summary: (c) => (c.book ? `${c.book} · whole book` : 'no book code yet'),

  form(config, onChange) {
    let c = { ...config };
    const book = h('input', { type: 'text', placeholder: 'e.g. UCONNME2250VivonaFall2026', spellcheck: 'false', autocomplete: 'off' }) as HTMLInputElement;
    book.value = c.book;
    const status = h('p', { class: 'status' });
    const fill = h('button', { type: 'button', class: 'secondary' }, login.signIn ? 'Sign in to zyBooks' : 'Fill in from my open zyBooks tab') as HTMLButtonElement;
    const set = () => {
      c = { book: book.value.trim() };
      onChange(c);
    };
    book.addEventListener('input', set);
    fill.addEventListener('click', async () => {
      if (login.signIn) {
        fill.disabled = true;
        status.textContent = 'Sign in in the zyBooks window that opened, then open your book there: the window closes once you’re in.';
        status.dataset.tone = 'info';
        try {
          const got = await login.signIn();
          if (got.book) book.value = got.book;
          set();
          status.textContent = got.signedIn ? `Signed in to zyBooks${got.book ? `: ${got.book}` : ''}.` : 'The zyBooks window was closed before you signed in.';
          status.dataset.tone = got.signedIn ? 'ok' : 'error';
        } catch (e) {
          status.textContent = message(e);
          status.dataset.tone = 'error';
        } finally {
          fill.disabled = false;
        }
        return;
      }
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
      h(
        'p',
        { class: 'hint' },
        login.signIn
          ? 'Sign in to zyBooks here once (Pluset remembers it) and open your book in that window, or type its code (it’s in the book’s address, after /zybook/). Sync captures the whole book.'
          : 'Log into zyBooks in another tab and open your book, then fill in the book code from it. Sync captures the whole book.',
      ),
      h('label', { class: 'field' }, h('span', {}, 'Book code'), book),
      fill,
      status,
    );
  },

  async sync({ space, source, onProgress, signal }): Promise<SyncResult> {
    const { book } = source.config;
    if (!book) return { added: 0, updated: 0, failed: [], message: 'Add the book code in this source’s settings first.', needsSetup: true };

    onProgress('Looking for your zyBooks login…');
    // Pluset asks zyBooks with the student's login (an open zyBooks tab's, or Pluset's own in Obsidian).
    let tokens: string[];
    let tabId: number | undefined;
    const signInHint = 'Sign in to zyBooks: open this source’s Settings and use “Sign in to zyBooks”.';
    try {
      ({ tokens, tabId } = await login.tokens());
    } catch (e) {
      return { added: 0, updated: 0, failed: [], message: login.signIn ? `${message(e)} ${signInHint}` : `${message(e)} Pluset uses that tab’s login to capture the book.`, needsLogin: !!login.signIn, needsSetup: !!login.signIn };
    }
    if (!tokens.length)
      return login.signIn
        ? { added: 0, updated: 0, failed: [], message: `Pluset isn’t signed in to zyBooks. ${signInHint}`, needsLogin: true, needsSetup: true }
        : { added: 0, updated: 0, failed: [], message: 'Pluset couldn’t find your zyBooks login in the open zyBooks tab. Reload that tab, check you’re logged in, then sync again.' };
    const res: SyncResult = { added: 0, updated: 0, failed: [] };
    let failedInARow = 0;
    let stop = false;
    /** Captures one section; 'gone' if zyBooks has no such section. */
    const capture = async (ch: number, sec: number): Promise<'ok' | 'gone' | 'failed'> => {
      try {
        const { meta } = await captureZySection(space.id, source.id, book, ch, sec, tokens);
        res.added++;
        failedInARow = 0;
        onProgress(`✓ ${meta.unit} ${meta.title}`);
        await sleep(250);
        return 'ok';
      } catch (e) {
        if (e instanceof NotFoundError) return 'gone';
        if (e instanceof AuthError) {
          res.failed.push(`${login.signIn ? `zyBooks wants you to sign in again. ${signInHint}` : message(e)} (zyBooks answered: ${lastAttempts() || 'nothing'})`);
          stop = true;
        } else {
          res.failed.push(`${ch}.${sec}: ${message(e)}`);
          if (++failedInARow >= 3) {
            res.failed.push('Stopped after three sections in a row failed.');
            stop = true;
          }
        }
        return 'failed';
      }
    };

    // The book's table of contents: exactly its chapters and sections, however they're numbered.
    onProgress('Reading the book’s table of contents…');
    let contents: BookChapter[] | null = null;
    let contentsError = '';
    try {
      contents = await fetchBookChapters(book, tokens);
    } catch (e) {
      if (e instanceof AuthError) return { ...res, message: `${login.signIn ? `zyBooks wants you to sign in again. ${signInHint}` : message(e)} (zyBooks answered: ${lastAttempts() || 'nothing'})`, needsLogin: true, needsSetup: !!login.signIn };
      contentsError = `${message(e)}${lastAttempts() ? ` (zyBooks answered: ${lastAttempts()})` : ''}`;
    }
    if (contents?.some((c) => c.sections.length)) {
      let missed = 0;
      for (const c of contents) {
        for (const s of c.sections) {
          if (signal.aborted || stop) return res;
          if ((await capture(c.number, s.number)) !== 'gone') continue;
          res.failed.push(`${c.number}.${s.number}: in the table of contents, but zyBooks didn’t return it`);
          // None of the first few come back: the way Pluset asks for a section is what's wrong.
          if (!res.added && ++missed >= 3) {
            res.message = await cantFetchSections(tabId, c.sections[0]?.raw);
            return res;
          }
        }
      }
      return res;
    }

    // No table of contents: find the first chapter (a course's book may start past chapter 1), then
    // take each chapter's sections until zyBooks has no more, and chapters until one has none.
    onProgress('Looking for the book’s first chapter…');
    let first = 0;
    for (let ch = 1; ch <= MAX_CHAPTERS && !signal.aborted && !stop; ch++) {
      const got = await capture(ch, 1);
      if (got === 'ok') {
        first = ch;
        break;
      }
    }
    if (!first) {
      if (!stop && !signal.aborted)
        res.message = `zyBooks returned no chapters for “${book}”. Check the book code (it’s in the address of your book on learn.zybooks.com, after /zybook/).${contentsError ? ` Its table of contents couldn’t be read: ${contentsError}.` : ''} zyBooks answered: ${lastAttempts() || 'nothing'}.`;
      return res;
    }
    for (let ch = first; ch <= MAX_CHAPTERS && !signal.aborted && !stop; ch++) {
      if (ch > first && (await capture(ch, 1)) !== 'ok') break; // past the last chapter (or a failure: noted)
      for (let sec = 2; sec <= MAX_SECTIONS && !signal.aborted && !stop; sec++) {
        if ((await capture(ch, sec)) === 'gone') break; // past the chapter's last section
      }
    }
    return res;
  },
};
