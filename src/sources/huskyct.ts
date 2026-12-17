// HuskyCT source: the slides and other documents (PDF, PowerPoint, Word) posted in a
// HuskyCT course, also inside zip files, fetched with the student's HuskyCT login. The student can leave out
// folders that aren't lecture material. Each Sync brings in new files, re-imports
// changed ones and drops ones that were removed from the course.

import { h } from '../app/dom';
import { courseFiles, courseFromOpenTab, courseName, downloadFile, HuskyAuthError, HUSKYCT_HOSTS, myCourses, parseCourseLink, signedIn, walkCourse, type CourseFile, type CourseNode, type CourseRef, type MyCourse } from '../huskyct/api';
import { listUnits, type UnitMeta } from '../core/storage';
import { readZip, type ZipArchive } from '../core/zip';
import { fileToUnit, pdfVersion } from './fileUnits';
import { slideMode, slideVersion } from './slideRender';
import { DOC_EXT } from './indexNote';
import type { SourceAdapter, SyncResult } from './types';
import { syncUnits, type SyncItem } from './unitSync';

export interface HuskyConfig {
  /** The course link as pasted. */
  courseUrl: string;
  host: string;
  courseId: string;
  courseName: string;
  /** Folders left out (their content IDs); everything else is synced, including folders added later. */
  skip: string[];
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const baseName = (name: string) => name.replace(/\.[^.]+$/, '').replace(/_+/g, ' ').trim();
// Sources saved before sync existed only have the pasted link.
const refOf = (c: HuskyConfig): CourseRef | null => (c.host && c.courseId ? { host: c.host, courseId: c.courseId } : parseCourseLink(c.courseUrl ?? ''));
const ZIP = /\.zip$/i;

/**
 * Signs the student in to HuskyCT where Pluset keeps its own login (Obsidian: a HuskyCT window,
 * obsidian/huskyctSession.ts); true once signed in. Absent in the browser, which has its own login.
 */
let signIn: (() => Promise<boolean>) | null = null;
/** The same without showing anything, when the university's sign-in still remembers the student. */
let signInQuietly: (() => Promise<boolean>) | null = null;

export function useHuskySignIn(fn: () => Promise<boolean>, quietly?: () => Promise<boolean>): void {
  signIn = fn;
  signInQuietly = quietly ?? null;
}
/**
 * Runs `fn` against HuskyCT; when the login has run out, signs in again (quietly first, then, if
 * `ask`, by showing the sign-in where Pluset keeps its own login) and tries once more.
 */
export async function withHuskyLogin<T>(fn: () => Promise<T>, ask = false): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (!(e instanceof HuskyAuthError)) throw e;
    if (signInQuietly && (await signInQuietly().catch(() => false))) return fn();
    if (ask && signIn && (await signIn())) return fn();
    throw e;
  }
}

/** The HuskyCT course a source's settings point at, or null. */
export const huskyCourse = (c: HuskyConfig): CourseRef | null => refOf(c);

const QUIET_EVERY = 30 * 60_000; // checking on its own: at most every 30 minutes per course
const lastQuiet = new Map<string, number>();

/** How a synced file's version is told, from its fingerprint `base` and its name. */
function fileVersion(base: string, fileName: string, mode: string | null) {
  return mode && /\.pptx$/i.test(fileName) ? slideVersion(base, mode) : { version: /\.pdf$/i.test(fileName) ? pdfVersion(base) : base };
}

/** A file inside a zip: the zip's key and the file's path in it. */
export const zipEntryKey = (zipKey: string, entry: string) => `${zipKey}::${entry}`;

/**
 * The files in a zip Pluset can read (PDF, PowerPoint, Word), in the zip's order, and the rest
 * (other kinds, and nested zips). Folders and the extra files a Mac adds are left out.
 */
export function zipEntries(names: string[]): { readable: string[]; other: string[] } {
  const files = names.filter((n) => !n.endsWith('/') && !/(^|\/)(__MACOSX\/|\._|\.DS_Store$|Thumbs\.db$|~\$)/i.test(n));
  return { readable: files.filter((n) => DOC_EXT.test(n)), other: files.filter((n) => !DOC_EXT.test(n)) };
}

interface ZipContents {
  /** Paths of the files in it to sync. */
  entries: string[];
  /** The zip, downloaded when first needed (null: not a zip Pluset can read). */
  archive: () => Promise<ZipArchive | null>;
  /** When it couldn't be read: the stored version of each file it brought in before, to keep. */
  keep?: Map<string, string>;
}

/**
 * The files of a zip on HuskyCT. A zip that hasn't changed since the last sync isn't downloaded:
 * its files are the ones it brought in then (and only one that changed downloads it again).
 */
async function zipContents(ref: CourseRef, z: CourseFile, stored: UnitMeta[], other: CourseFile[], res: SyncResult, onProgress: (m: string) => void, signal: AbortSignal): Promise<ZipContents> {
  const prefix = zipEntryKey(z.key, '');
  const before = stored.filter((m) => m.origin!.key.startsWith(prefix));
  let archive: Promise<ZipArchive | null> | null = null;
  const get = () =>
    (archive ??= (async () => {
      onProgress(`Downloading ${z.fileName}…`);
      return readZip(await (await downloadFile(ref, z, signal)).arrayBuffer());
    })());
  if (before.length && before.every((m) => m.origin!.version.startsWith(`${z.version}|`))) {
    return { entries: before.map((m) => m.origin!.key.slice(prefix.length)), archive: get };
  }
  try {
    const zip = await get();
    if (!zip) throw new Error('it isn’t a zip file Pluset can open');
    const { readable, other: rest } = zipEntries(zip.names);
    other.push(...rest.map((n) => ({ ...z, fileName: n.split('/').pop()! })));
    if (!readable.length) onProgress(`${z.fileName}: no PDF, PowerPoint or Word files inside`);
    return { entries: readable, archive: get };
  } catch (e) {
    if (e instanceof HuskyAuthError) throw e;
    res.failed.push(`${z.fileName}: ${message(e)}`);
    return { entries: before.map((m) => m.origin!.key.slice(prefix.length)), archive: get, keep: new Map(before.map((m) => [m.origin!.key, m.origin!.version])) };
  }
}

async function syncCourse(space: string, sourceId: string, c: HuskyConfig, onProgress: (m: string) => void, signal: AbortSignal): Promise<SyncResult> {
  const res: SyncResult = { added: 0, updated: 0, failed: [], removed: 0, unchanged: 0 };
  const ref = refOf(c);
  if (!ref) return { ...res, message: 'Add the course link in this source’s Settings first.' };
  onProgress(`Reading ${c.courseName || 'the course'} on HuskyCT…`);
  const tree = await walkCourse(ref, { skip: new Set(c.skip ?? []), signal });
  res.failed.push(...tree.errors);
  const listed = await courseFiles(ref, tree.nodes, signal);
  const readable = listed.files.filter((f) => DOC_EXT.test(f.fileName) || ZIP.test(f.fileName));
  const other = listed.files.filter((f) => !DOC_EXT.test(f.fileName) && !ZIP.test(f.fileName));
  const zips = readable.filter((f) => ZIP.test(f.fileName));
  // What each zip held at the last sync (its files' units), so an unchanged zip isn't downloaded again.
  const stored = zips.length ? (await listUnits(space)).filter((m) => m.source === sourceId && m.origin) : [];
  const fromZip = await Promise.all(zips.map(async (z) => [z.key, await zipContents(ref, z, stored, other, res, onProgress, signal)] as const));
  const zipItems = new Map(fromZip);
  // PowerPoint: also how it would be shown, so slides imported as text are redone once they can be drawn.
  const pptx = readable.some((f) => /\.pptx$/i.test(f.fileName)) || fromZip.some(([, z]) => z.entries.some((e) => /\.pptx$/i.test(e)));
  const mode = pptx ? await slideMode() : null;
  const names = new Map<string, string>();
  const items: SyncItem[] = readable.flatMap((f): SyncItem[] => {
    const zip = zipItems.get(f.key);
    if (!zip) {
      names.set(f.key, f.fileName);
      return [
        {
          key: f.key,
          folder: f.path,
          prepare: async () => ({
            ...fileVersion(f.version, f.fileName, mode),
            label: baseName(f.fileName),
            build: async () => {
              onProgress(`Downloading ${f.fileName}…`);
              return fileToUnit(await downloadFile(ref, f, signal), space, onProgress);
            },
          }),
        },
      ];
    }
    return zip.entries.map((entry) => {
      const key = zipEntryKey(f.key, entry);
      const fileName = entry.split('/').pop()!;
      names.set(key, `${f.fileName} › ${entry}`);
      return {
        key,
        // In a folder named after the zip (and the zip's own folders).
        folder: [...f.path, f.fileName.replace(ZIP, ''), ...entry.split('/').slice(0, -1).filter(Boolean)],
        prepare: async () => {
          // The zip couldn't be read this time: keep what it brought in before.
          const kept = zip.keep?.get(key);
          if (kept) return { version: kept, label: baseName(fileName), build: () => Promise.reject(new Error('unreachable')) };
          return {
            ...fileVersion(`${f.version}|${entry}`, fileName, mode),
            label: baseName(fileName),
            build: async () => {
              const bytes = await (await zip.archive())?.bytes(entry);
              if (!bytes) throw new Error(`${entry} is compressed in a way Pluset can’t open. Unzip it on your computer and add it with “Add files”.`);
              return fileToUnit(new File([bytes], fileName), space, onProgress);
            },
          };
        },
      };
    });
  });
  await syncUnits({
    space,
    sourceId,
    items,
    complete: () => tree.complete && listed.complete,
    goneReason: 'no longer on HuskyCT, or in a folder you left out',
    name: (key) => names.get(key),
    onProgress,
    signal,
    res,
  });
  if (other.length) {
    const kinds = [...new Set(other.map((f) => `.${(f.fileName.split('.').pop() ?? '?').toLowerCase()}`))];
    res.message = `Skipped ${other.length} file${other.length === 1 ? '' : 's'} Pluset can’t read (${kinds.slice(0, 6).join(', ')}).${kinds.some((k) => k === '.ppt' || k === '.doc') ? ' Old .ppt/.doc files need saving as .pptx/.docx.' : ''}`;
  }
  if (!listed.files.length && tree.complete) res.message = 'No files found in this course’s content (outside the folders you left out).';
  return res;
}

export const huskyctAdapter: SourceAdapter<HuskyConfig> = {
  kind: 'huskyct',
  label: 'HuskyCT',
  description: 'Lecture slides and other files (PDF, PowerPoint, Word) posted in a HuskyCT course, fetched with your HuskyCT login.',
  status: 'auto',
  choosable: true,
  defaults: () => ({ courseUrl: '', host: '', courseId: '', courseName: '', skip: [] }),
  summary: (c) => {
    if (!refOf(c)) return c.courseUrl ? 'check the course link in Settings' : 'no course chosen yet';
    const n = c.skip?.length ?? 0;
    return `${c.courseName || refOf(c)!.courseId}${n ? ` · ${n} folder${n === 1 ? '' : 's'} left out` : ''}`;
  },
  form: huskyForm,

  async sync({ space, source, onProgress, signal }) {
    try {
      try {
        return await syncCourse(space.id, source.id, source.config, onProgress, signal);
      } catch (e) {
        // HuskyCT's login runs out after a while; the university's sign-in often still knows the student.
        if (!(e instanceof HuskyAuthError) || !signInQuietly || !(await signInQuietly().catch(() => false))) throw e;
        return await syncCourse(space.id, source.id, source.config, onProgress, signal);
      }
    } catch (e) {
      // With a sign-in of its own, the settings (opened for it) have the button to sign in again.
      if (e instanceof HuskyAuthError) return { added: 0, updated: 0, failed: [], message: e.message, needsLogin: true, needsSetup: !!signIn };
      throw e;
    }
  },

  async canSyncQuietly(c) {
    const ref = refOf(c);
    if (!ref) return false;
    const key = `${ref.host}/${ref.courseId}`;
    if (Date.now() - (lastQuiet.get(key) ?? 0) < QUIET_EVERY) return false;
    lastQuiet.set(key, Date.now());
    return true;
  },
};

/* ---------- Settings form ---------- */

function huskyForm(config: HuskyConfig, onChange: (c: HuskyConfig) => void): HTMLElement {
  let c: HuskyConfig = { ...huskyctAdapter.defaults(), ...config, skip: config.skip ?? [] };
  const set = (patch: Partial<HuskyConfig>) => {
    c = { ...c, ...patch };
    onChange(c);
  };
  const link = h('input', { type: 'text', placeholder: 'Paste the course’s link from HuskyCT, e.g. https://lms.uconn.edu/ultra/courses/_123456_1/outline', spellcheck: 'false', autocomplete: 'off' }) as HTMLInputElement;
  link.value = c.courseUrl ?? '';
  const fill = h('button', { type: 'button', class: 'secondary' }, 'Fill in from my open HuskyCT tab') as HTMLButtonElement;
  const login = h('button', { type: 'button', class: 'secondary' }, 'Sign in to HuskyCT') as HTMLButtonElement;
  const pick = h('button', { type: 'button', class: 'secondary' }, 'Choose from my courses') as HTMLButtonElement;
  const courses = h('select', { hidden: '' }) as HTMLSelectElement;
  const load = h('button', { type: 'button', class: 'secondary' }, 'Load course contents') as HTMLButtonElement;
  const status = h('p', { class: 'status', role: 'status' });
  const tree = h('div', { class: 'src-sections' });
  const say = (text: string, tone: 'ok' | 'error' | 'info' = 'info') => {
    status.textContent = text;
    status.dataset.tone = tone;
  };

  const useLink = (value: string) => {
    const ref = parseCourseLink(value);
    if (!ref) {
      set({ courseUrl: value.trim(), host: '', courseId: '' });
      tree.replaceChildren();
      if (value.trim()) say('That doesn’t look like a HuskyCT course link. Open the course on HuskyCT and copy the address from the address bar.', 'error');
      return false;
    }
    const changed = ref.courseId !== c.courseId || ref.host !== c.host;
    set({ courseUrl: value.trim(), ...ref, ...(changed ? { courseName: '', skip: [] } : {}) });
    if (changed) tree.replaceChildren();
    say(`Course ${ref.courseId}. Load its contents to check your login and choose folders.`);
    return true;
  };
  link.addEventListener('change', () => {
    if (useLink(link.value)) void loadTree();
  });
  fill.addEventListener('click', async () => {
    const ref = await courseFromOpenTab().catch(() => null);
    if (!ref) return say('No HuskyCT course is open in a tab. Open the course on HuskyCT (lms.uconn.edu) first.', 'error');
    link.value = `${ref.host}/ultra/courses/${ref.courseId}/outline`;
    if (useLink(link.value)) void loadTree();
  });
  load.addEventListener('click', () => void loadTree());
  login.addEventListener('click', async () => {
    login.disabled = true;
    say('Sign in in the HuskyCT window that opened; it closes once you’re in.');
    try {
      if (!(await signIn!())) return say('The HuskyCT window was closed before you signed in.', 'error');
      say('Signed in to HuskyCT.', 'ok');
      if (refOf(c)) void loadTree();
      else void listCourses();
    } catch (e) {
      say(message(e), 'error');
    } finally {
      login.disabled = false;
    }
  });
  pick.addEventListener('click', () => void listCourses());
  courses.addEventListener('change', () => {
    const host = refOf(c)?.host ?? HUSKYCT_HOSTS[0]!;
    if (!courses.value) return;
    link.value = `${host}/ultra/courses/${courses.value}/outline`;
    if (useLink(link.value)) void loadTree();
  });

  async function listCourses(): Promise<void> {
    pick.disabled = true;
    say('Asking HuskyCT for your courses…');
    try {
      const mine: MyCourse[] = await myCourses(refOf(c)?.host);
      if (!mine.length) return say('HuskyCT lists no courses for you.', 'error');
      courses.replaceChildren(
        h('option', { value: '' }, 'Choose a course…'),
        ...mine.map((m) => h('option', { value: m.id }, m.code && m.code !== m.name ? `${m.name} (${m.code})` : m.name)),
      );
      courses.value = c.courseId && mine.some((m) => m.id === c.courseId) ? c.courseId : '';
      courses.hidden = false;
      say(`${mine.length} course${mine.length === 1 ? '' : 's'}, most recently opened first.`, 'ok');
    } catch (e) {
      say(e instanceof HuskyAuthError && signIn ? 'Sign in to HuskyCT first.' : message(e), 'error');
    } finally {
      pick.disabled = false;
    }
  }

  async function loadTree(): Promise<void> {
    const ref = refOf(c);
    if (!ref) return say('Paste the course link first.', 'error');
    load.disabled = true;
    say('Reading the course on HuskyCT…');
    try {
      const name = await courseName(ref);
      const { nodes, complete } = await walkCourse(ref, { onFolder: (t) => say(`Reading ${t}…`) });
      if (name) set({ courseName: name });
      const folders = nodes.filter((n) => n.folder && !n.page);
      say(`${name ? `${name}: ` : ''}${folders.length} folder${folders.length === 1 ? '' : 's'}${complete ? '' : ' (some couldn’t be opened)'}. Files in ticked folders are synced.`, 'ok');
      tree.replaceChildren(folderPicker(nodes));
    } catch (e) {
      say(e instanceof HuskyAuthError && signIn ? 'HuskyCT wants you to sign in: use “Sign in to HuskyCT”, then load the contents again.' : message(e), 'error');
    } finally {
      load.disabled = false;
    }
  }

  function folderPicker(nodes: CourseNode[]): HTMLElement {
    // Ultra document pages are stored as folders, but they're pages: not offered here.
    const folders = nodes.filter((n) => n.folder && !n.page);
    const top = nodes.filter((n) => !n.path.length && (!n.folder || n.page)).length;
    if (!folders.length) return h('p', { class: 'hint' }, 'This course has no folders; every file in it is synced.');
    const skip = new Set(c.skip);
    // Each folder's ancestors, by ID, to tick and untick whole branches.
    const byPath = new Map<string, CourseNode>();
    const parents = new Map<string, string[]>();
    for (const f of folders) {
      byPath.set([...f.path, f.title].join('\u0000'), f);
      const ids: string[] = [];
      for (let i = 1; i <= f.path.length; i++) {
        const p = byPath.get(f.path.slice(0, i).join('\u0000'));
        if (p) ids.push(p.id);
      }
      parents.set(f.id, ids);
    }
    const boxes = folders.map((f) => {
      const box = h('input', { type: 'checkbox' }) as HTMLInputElement;
      box.checked = !skip.has(f.id) && !parents.get(f.id)!.some((p) => skip.has(p));
      return { f, box };
    });
    const save = () => {
      // Store only the outermost unticked folders: what's inside them is skipped with them.
      const off = new Set(boxes.filter((b) => !b.box.checked).map((b) => b.f.id));
      set({ skip: [...off].filter((id) => !parents.get(id)!.some((p) => off.has(p))) });
    };
    for (const b of boxes)
      b.box.addEventListener('change', () => {
        for (const o of boxes) if (parents.get(o.f.id)!.includes(b.f.id)) o.box.checked = b.box.checked;
        save();
      });
    return h(
      'div',
      { class: 'field' },
      h('span', {}, 'Folders to sync (untick ones that aren’t lecture material, like assignments or exams):'),
      ...boxes.map(({ f, box }) => h('label', { class: 'check', style: `margin-left: ${f.path.length * 18}px` }, box, ` ${f.title}`)),
      top ? h('p', { class: 'hint' }, `Files placed directly in the course (not in a folder) are always synced.`) : '',
    );
  }

  if (c.courseId) say(c.courseName ? `${c.courseName}. Load its contents to change which folders are synced.` : `Course ${c.courseId}.`);
  // Signed in or not, said up front where Pluset keeps its own login.
  if (signIn)
    void signedIn(refOf(c)?.host).then(
      (yes) => {
        login.textContent = yes ? 'Sign in again' : 'Sign in to HuskyCT';
        if (!yes) say('Not signed in to HuskyCT yet: use “Sign in to HuskyCT”.', 'info');
      },
      () => {},
    );
  return h(
    'div',
    { class: 'src-form' },
    h(
      'p',
      { class: 'hint' },
      signIn
        ? 'Sign in to HuskyCT here once (Pluset remembers it), then choose the course. Pluset uses that login to read the course’s files; it never changes anything on HuskyCT.'
        : 'Log into HuskyCT in another tab and open the course. Pluset uses that login to read the course’s files; it never changes anything on HuskyCT.',
    ),
    signIn ? h('div', { class: 'src-folder' }, login, pick) : '',
    signIn ? courses : '',
    h('label', { class: 'field' }, h('span', {}, 'Course link'), link),
    h('div', { class: 'src-folder' }, signIn ? '' : fill, signIn ? '' : pick, load),
    signIn ? '' : courses,
    status,
    tree,
  );
}
