// HuskyCT (UConn's Blackboard Learn) through Blackboard's REST API, using the
// student's own HuskyCT login (the browser's session). Read-only: only GET requests,
// only to HuskyCT. Nothing is sent anywhere else.

import { mapLimited } from '../ai/parallel';

export const HUSKYCT_HOSTS = ['https://lms.uconn.edu', 'https://huskyct.uconn.edu'];
// A local stand-in server is allowed for testing.
const allowedHost = (origin: string) => HUSKYCT_HOSTS.includes(origin) || /^http:\/\/127\.0\.0\.1:\d+$/.test(origin);

export interface CourseRef {
  /** "https://lms.uconn.edu" */
  host: string;
  /** Blackboard's course ID, e.g. "_123456_1". */
  courseId: string;
}

/** The course a HuskyCT link points at (Ultra or Original course view), or null. */
export function parseCourseLink(link: string): CourseRef | null {
  let url: URL;
  try {
    url = new URL(link.trim());
  } catch {
    return null;
  }
  if (!allowedHost(url.origin)) return null;
  const m = /\/courses\/(_\d+_\d+)/.exec(url.pathname) ?? /[?&#](?:course_id|id|courseId)=(_\d+_\d+)/.exec(url.search + url.hash) ?? /(_\d+_\d+)/.exec(url.pathname + url.search + url.hash);
  return m ? { host: url.origin, courseId: m[1]! } : null;
}

export class HuskyAuthError extends Error {
  constructor() {
    super('HuskyCT didn’t accept your login. Open HuskyCT (lms.uconn.edu) in a tab, log in, then try again.');
  }
}

export class HuskyNotFoundError extends Error {}

const API = '/learn/api/public';

async function request(ref: CourseRef, path: string, signal?: AbortSignal): Promise<Response> {
  if (!allowedHost(ref.host)) throw new Error('That isn’t a HuskyCT address.');
  const r = await fetch(ref.host + path, { credentials: 'include', signal, headers: { accept: 'application/json' } });
  if (r.status === 401) throw new HuskyAuthError();
  if (r.status === 403) throw Object.assign(new Error('HuskyCT says you don’t have access to this.'), { forbidden: true });
  if (r.status === 404) throw new HuskyNotFoundError('Not found on HuskyCT.');
  if (!r.ok) throw new Error(`HuskyCT answered ${r.status}.`);
  return r;
}

async function getJson<T>(ref: CourseRef, path: string, signal?: AbortSignal): Promise<T> {
  const r = await request(ref, path, signal);
  // Not logged in, HuskyCT sends its login page instead of data.
  if (!(r.headers.get('content-type') ?? '').includes('json')) throw new HuskyAuthError();
  return (await r.json()) as T;
}

/** Every result of a paged list. */
async function getAll<T>(ref: CourseRef, path: string, signal?: AbortSignal): Promise<T[]> {
  const out: T[] = [];
  let next: string | undefined = path;
  for (let pages = 0; next && pages < 50; pages++) {
    const page: { results?: T[]; paging?: { nextPage?: string } } = await getJson(ref, next, signal);
    out.push(...(page.results ?? []));
    next = page.paging?.nextPage || undefined;
  }
  return out;
}

/** The course's name ("ME 2250: Fluid Mechanics"), or null if HuskyCT won't say. */
export async function courseName(ref: CourseRef, signal?: AbortSignal): Promise<string | null> {
  for (const v of ['v3', 'v2', 'v1']) {
    try {
      const c = await getJson<{ name?: string; courseId?: string }>(ref, `${API}/${v}/courses/${ref.courseId}`, signal);
      return c.name ?? c.courseId ?? null;
    } catch (e) {
      if (e instanceof HuskyAuthError) throw e;
    }
  }
  return null;
}

export interface BbContent {
  id: string;
  title?: string;
  hasChildren?: boolean;
  modified?: string;
  contentHandler?: { id?: string };
  availability?: { available?: string };
}

export interface CourseNode {
  id: string;
  title: string;
  /** Titles of the folders it's in, outermost first. */
  path: string[];
  folder: boolean;
  content: BbContent;
}

const FOLDER_HANDLERS = /x-bb-(folder|lesson|module|lessonplan)$/;
/** Content that can carry files: uploaded files, items with attachments, Ultra documents. */
const FILE_HANDLERS = /x-bb-(file|document|blankpage)$/;

const isFolder = (c: BbContent) => !!c.hasChildren || FOLDER_HANDLERS.test(c.contentHandler?.id ?? '');

/**
 * The course's content tree, in course order. Folders in `skip` (and everything in
 * them) are listed but not opened. `complete` is false if part of it couldn't be read.
 */
export async function walkCourse(ref: CourseRef, opts: { skip?: Set<string>; signal?: AbortSignal; onFolder?: (title: string) => void } = {}): Promise<{ nodes: CourseNode[]; complete: boolean; errors: string[] }> {
  const nodes: CourseNode[] = [];
  const errors: string[] = [];
  let complete = true;
  const base = `${API}/v1/courses/${ref.courseId}/contents`;
  const visit = async (items: BbContent[], path: string[], depth: number) => {
    for (const c of items) {
      if (opts.signal?.aborted) return;
      if (c.availability?.available === 'No') continue; // hidden from students
      const node: CourseNode = { id: c.id, title: (c.title ?? '').trim() || 'Untitled', path, folder: isFolder(c), content: c };
      nodes.push(node);
      if (!node.folder || opts.skip?.has(c.id) || depth >= 8 || nodes.length > 3000) continue;
      opts.onFolder?.(node.title);
      try {
        await visit(await getAll<BbContent>(ref, `${base}/${c.id}/children?limit=200`, opts.signal), [...path, node.title], depth + 1);
      } catch (e) {
        if (e instanceof HuskyAuthError) throw e;
        complete = false;
        errors.push(`${[...path, node.title].join(' › ')}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  };
  await visit(await getAll<BbContent>(ref, `${base}?limit=200`, opts.signal), [], 0);
  return { nodes, complete: complete && !opts.signal?.aborted, errors };
}

export interface CourseFile {
  /** Stable key: content ID + attachment ID. */
  key: string;
  contentId: string;
  attachmentId: string;
  fileName: string;
  /** Changes when the instructor edits or replaces it. */
  version: string;
  path: string[];
  itemTitle: string;
}

/** The files attached to the course's items (not in skipped folders). */
export async function courseFiles(ref: CourseRef, nodes: CourseNode[], signal?: AbortSignal): Promise<{ files: CourseFile[]; complete: boolean }> {
  let complete = true;
  const items = nodes.filter((n) => !n.folder && FILE_HANDLERS.test(n.content.contentHandler?.id ?? ''));
  const lists = await mapLimited(items, 4, async (n) => {
    if (signal?.aborted) return [];
    try {
      const atts = await getAll<{ id: string; fileName?: string }>(ref, `${API}/v1/courses/${ref.courseId}/contents/${n.id}/attachments`, signal);
      return atts.map((a) => ({
        key: `${n.id}/${a.id}`,
        contentId: n.id,
        attachmentId: a.id,
        fileName: a.fileName || n.title,
        version: `${n.content.modified ?? ''}|${a.id}|${a.fileName ?? ''}`,
        path: n.path,
        itemTitle: n.title,
      }));
    } catch (e) {
      if (e instanceof HuskyAuthError) throw e;
      if (!(e instanceof HuskyNotFoundError) && !(e as { forbidden?: boolean }).forbidden) complete = false;
      return [];
    }
  });
  return { files: lists.flat(), complete };
}

export async function downloadFile(ref: CourseRef, f: CourseFile, signal?: AbortSignal): Promise<File> {
  const r = await request(ref, `${API}/v1/courses/${ref.courseId}/contents/${f.contentId}/attachments/${f.attachmentId}/download`, signal);
  const blob = await r.blob();
  if ((r.headers.get('content-type') ?? '').includes('text/html') && !/\.html?$/i.test(f.fileName)) throw new HuskyAuthError();
  return new File([blob], f.fileName, { type: blob.type });
}

/** An open HuskyCT tab's course, if any (for "Fill in from my open HuskyCT tab"). */
export async function courseFromOpenTab(): Promise<CourseRef | null> {
  const tabs = await chrome.tabs.query({ url: HUSKYCT_HOSTS.map((h) => `${h}/*`) });
  for (const t of tabs.sort((a, b) => (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0))) {
    const ref = parseCourseLink(t.url ?? '');
    if (ref) return ref;
  }
  return null;
}
