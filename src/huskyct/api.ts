// HuskyCT (UConn's Blackboard Learn) through Blackboard's REST API, using the
// student's own HuskyCT login (the browser's session). Read-only: only GET requests,
// only to HuskyCT. Nothing is sent anywhere else.

import { mapLimited } from '../ai/parallel';

export const HUSKYCT_HOSTS = ['https://lms.uconn.edu', 'https://huskyct.uconn.edu'];
// HuskyCT redirects file downloads (bbcswebdav links) to Blackboard's file host for UConn,
// alt-5849b9bae4172.blackboard.com, which redirects again to Blackboard's file storage
// (e.g. prod02-use1-prod02-xythos.prod.files.blackboard.com). Their CORS headers refuse requests
// sent with a login, so the extension has host permission for both in public/manifest.json.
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

/** How HuskyCT is reached with the student's login, and what to say when it wants them to log in. */
export interface HuskyAccess {
  fetch(url: string, init: { signal?: AbortSignal; headers: Record<string, string> }): Promise<Response>;
  loginHint: string;
}

/** In the browser: the browser's own HuskyCT login. Obsidian brings its own (obsidian/huskyctSession.ts). */
let access: HuskyAccess = {
  fetch: (url, init) => fetch(url, { ...init, credentials: 'include' }),
  loginHint: 'Open HuskyCT (lms.uconn.edu) in a tab, log in, then try again.',
};

export function useHuskyAccess(a: HuskyAccess): void {
  access = a;
}

export class HuskyAuthError extends Error {
  constructor() {
    super(`HuskyCT didn’t accept your login. ${access.loginHint}`);
  }
}

export class HuskyNotFoundError extends Error {}

const API = '/learn/api/public';

async function request(ref: CourseRef, path: string, signal?: AbortSignal): Promise<Response> {
  if (!allowedHost(ref.host)) throw new Error('That isn’t a HuskyCT address.');
  const r = await access.fetch(ref.host + path, { signal, headers: { accept: 'application/json' } });
  if (r.status === 401) throw new HuskyAuthError();
  if (r.status === 403) throw Object.assign(new Error('HuskyCT says you don’t have access to this.'), { forbidden: true });
  if (r.status === 404) throw new HuskyNotFoundError('Not found on HuskyCT.');
  // e.g. "The Content Item does not support file attachments" (Ultra documents)
  if (r.status === 400) throw Object.assign(new Error('HuskyCT doesn’t support this here.'), { unsupported: true });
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

export interface MyCourse {
  /** Blackboard's course ID, e.g. "_123456_1". */
  id: string;
  name: string;
  /** e.g. "ME3253-SEC001-1268". */
  code: string;
}

/** The courses the student is enrolled in, most recently opened first (HuskyCT's own list). */
export async function myCourses(host = HUSKYCT_HOSTS[0]!, signal?: AbortSignal): Promise<MyCourse[]> {
  const ref = { host, courseId: '' };
  type Membership = { courseId?: string; lastAccessed?: string; created?: string; course?: { id?: string; courseId?: string; name?: string; availability?: { available?: string } } };
  const rows = await getAll<Membership>(ref, `${API}/v1/users/me/courses?expand=course&limit=100`, signal);
  return rows
    .filter((m) => (m.course?.id ?? m.courseId) && m.course?.availability?.available !== 'No')
    .sort((a, b) => (b.lastAccessed ?? b.created ?? '').localeCompare(a.lastAccessed ?? a.created ?? ''))
    .map((m) => ({ id: (m.course?.id ?? m.courseId)!, name: m.course?.name ?? m.course?.courseId ?? m.courseId!, code: m.course?.courseId ?? '' }));
}

/** Whether HuskyCT takes the student's login right now. */
export async function signedIn(host = HUSKYCT_HOSTS[0]!, signal?: AbortSignal): Promise<boolean> {
  try {
    await getJson({ host, courseId: '' }, `${API}/v1/users/me`, signal);
    return true;
  } catch (e) {
    if (e instanceof HuskyAuthError) return false;
    throw e;
  }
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
  contentHandler?: {
    id?: string;
    /** An Ultra document: shown as a page, though stored as a folder. */
    isBbPage?: boolean;
    /** An assignment's instructions (HTML): its files are links in it, like an Ultra document's. */
    instructions?: string;
  };
  /** HTML; Ultra documents embed their files in it as links. */
  body?: string;
  availability?: { available?: string };
}

export interface CourseNode {
  id: string;
  title: string;
  /** Titles of the folders it's in, outermost first. */
  path: string[];
  /** Has content inside it (folders, modules, and Ultra documents). */
  folder: boolean;
  /** An Ultra document page: walked like a folder, but not offered as a folder to leave out. */
  page: boolean;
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
  // An Ultra document is a folder (isBbPage) holding one hidden "ultraDocumentBody" item with
  // its text and files; that item takes the page's title, and the page doesn't add to the path.
  const visit = async (items: BbContent[], path: string[], depth: number, page?: string) => {
    for (const c of items) {
      if (opts.signal?.aborted) return;
      if (c.availability?.available === 'No') continue; // hidden from students
      const title = (c.title ?? '').trim();
      const node: CourseNode = {
        id: c.id,
        title: page && (!title || title === 'ultraDocumentBody') ? page : title || 'Untitled',
        path,
        folder: isFolder(c),
        page: !!c.contentHandler?.isBbPage,
        content: c,
      };
      nodes.push(node);
      if (!node.folder || opts.skip?.has(c.id) || depth >= 8 || nodes.length > 3000) continue;
      if (!node.page) opts.onFolder?.(node.title);
      try {
        const children = await getAll<BbContent>(ref, `${base}/${c.id}/children?limit=200`, opts.signal);
        await visit(children, node.page ? path : [...path, node.title], depth + 1, node.page ? node.title : undefined);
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
  /** Stable key: content ID + attachment ID (or the embedded file's xid). */
  key: string;
  contentId: string;
  attachmentId: string;
  /** For a file embedded in an Ultra document: its link on HuskyCT. */
  url?: string;
  fileName: string;
  /** Changes when the instructor edits or replaces it. */
  version: string;
  path: string[];
  itemTitle: string;
}

const decodeEntities = (t: string) =>
  t.replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const attr = (tag: string, name: string) => {
  const m = new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, 'i').exec(tag);
  return m ? decodeEntities(m[2] ?? m[3] ?? '') : null;
};

export interface EmbeddedFile {
  /** Stable for the uploaded file: Blackboard's xid ("xid-201573049_1"). */
  id: string;
  fileName: string;
  url: string;
}

/**
 * Files embedded in an Ultra document's HTML: links carrying `data-bbfile` (name, type) that
 * point at HuskyCT's file store. Images and videos shown in the page are left out.
 */
export function embeddedFiles(html: string, host: string): EmbeddedFile[] {
  const out: EmbeddedFile[] = [];
  const seen = new Set<string>();
  for (const [tag] of html.matchAll(/<a\b[^>]*>/gi)) {
    const meta = attr(tag, 'data-bbfile');
    if (meta === null) continue;
    let info: { linkName?: string; displayName?: string; mimeType?: string; resourceUrl?: string } = {};
    try {
      info = JSON.parse(meta);
    } catch {
      /* use the link alone */
    }
    if (/^(image|video|audio)\//.test(info.mimeType ?? '')) continue;
    let url: URL;
    try {
      url = new URL(attr(tag, 'href') || info.resourceUrl || '', host);
    } catch {
      continue;
    }
    if (url.origin !== host || !url.pathname.startsWith('/bbcswebdav/')) continue;
    const id = /xid-[\d_]+/.exec(url.pathname)?.[0] ?? url.pathname;
    const fileName = (info.linkName || info.displayName || decodeURIComponent(url.pathname.split('/').pop() ?? '')).trim();
    if (!fileName || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, fileName, url: url.href });
  }
  return out;
}

/** HTML of an item that can hold file links: an Ultra document's body, an assignment's instructions. */
export const htmlWithFiles = (c: BbContent) => `${c.body ?? ''}${c.contentHandler?.instructions ?? ''}`;

/** The files attached to the course's items or embedded in its Ultra documents (not in skipped folders). */
export async function courseFiles(ref: CourseRef, nodes: CourseNode[], signal?: AbortSignal): Promise<{ files: CourseFile[]; complete: boolean }> {
  let complete = true;
  const items = nodes.filter((n) => !n.folder && FILE_HANDLERS.test(n.content.contentHandler?.id ?? ''));
  const lists = await mapLimited(items, 4, async (n) => {
    if (signal?.aborted) return [];
    try {
      // Ultra documents: files are links in the body (attachments aren't supported there).
      const body = n.content.body ?? (/x-bb-document$/.test(n.content.contentHandler?.id ?? '') ? (await getJson<BbContent>(ref, `${API}/v1/courses/${ref.courseId}/contents/${n.id}`, signal)).body : undefined);
      const embedded: CourseFile[] = embeddedFiles(body ?? '', ref.host).map((e) => ({
        key: `${n.id}/${e.id}`,
        contentId: n.id,
        attachmentId: e.id,
        url: e.url,
        fileName: e.fileName,
        // A replaced file gets a new xid; editing the page's text doesn't change it.
        version: `${e.id}|${e.fileName}`,
        path: n.path,
        itemTitle: n.title,
      }));
      if (n.content.title === 'ultraDocumentBody' || embedded.length) return embedded;
      const atts = await getAll<{ id: string; fileName?: string }>(ref, `${API}/v1/courses/${ref.courseId}/contents/${n.id}/attachments`, signal).catch((e) => {
        if ((e as { unsupported?: boolean }).unsupported) return [];
        throw e;
      });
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
  // Embedded files: their own link, which must be on the course's HuskyCT host.
  const path = f.url ? new URL(f.url) : null;
  if (path && path.origin !== ref.host) throw new Error('That file link isn’t on HuskyCT.');
  const r = await request(ref, path ? path.pathname + path.search : `${API}/v1/courses/${ref.courseId}/contents/${f.contentId}/attachments/${f.attachmentId}/download`, signal);
  const blob = await r.blob();
  if ((r.headers.get('content-type') ?? '').includes('text/html') && !/\.html?$/i.test(f.fileName)) throw new HuskyAuthError();
  return new File([blob], f.fileName, { type: blob.type });
}

/** An open HuskyCT tab's course, if any (for "Fill in from my open HuskyCT tab"). */
export async function courseFromOpenTab(): Promise<CourseRef | null> {
  if (typeof chrome === 'undefined' || !chrome.tabs) return null;
  const tabs = await chrome.tabs.query({ url: HUSKYCT_HOSTS.map((h) => `${h}/*`) });
  for (const t of tabs.sort((a, b) => (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0))) {
    const ref = parseCourseLink(t.url ?? '');
    if (ref) return ref;
  }
  return null;
}

/**
 * The files of the HuskyCT page at `pageUrl` (for Ask about the whole page): the content item
 * it shows (an Ultra document, an item, a folder) with its attachments and embedded files,
 * and those of the items directly inside it. Links on the course's own host; [] for a page
 * that isn't a course item.
 */
export async function pageFiles(pageUrl: string, max = 8): Promise<{ name: string; url: string }[]> {
  const ref = parseCourseLink(pageUrl);
  if (!ref) return [];
  const url = new URL(pageUrl);
  const ids = [...(url.pathname + url.search + url.hash).matchAll(/_\d+_\d+/g)].map((m) => m[0]).filter((id) => id !== ref.courseId);
  const contentId = /[?&#]content_id=(_\d+_\d+)/.exec(url.search + url.hash)?.[1] ?? ids[ids.length - 1];
  if (!contentId) return [];
  const base = `${API}/v1/courses/${ref.courseId}/contents`;
  const item = await getJson<BbContent>(ref, `${base}/${contentId}`);
  const items = [item];
  if (isFolder(item)) {
    const children = await getAll<BbContent>(ref, `${base}/${contentId}/children?limit=200`).catch(() => []);
    items.push(...children.filter((c) => c.availability?.available !== 'No'));
  }
  const out: { name: string; url: string }[] = [];
  const seen = new Set<string>();
  const add = (name: string, link: string) => {
    if (out.length < max && !seen.has(link)) {
      seen.add(link);
      out.push({ name, url: link });
    }
  };
  for (const c of items) {
    if (out.length >= max) break;
    for (const e of embeddedFiles(htmlWithFiles(c), ref.host)) add(e.fileName, e.url);
    if (c.title === 'ultraDocumentBody' || !FILE_HANDLERS.test(c.contentHandler?.id ?? '')) continue;
    const atts = await getAll<{ id: string; fileName?: string }>(ref, `${base}/${c.id}/attachments`).catch(() => []);
    for (const a of atts) add(a.fileName || c.title || 'attachment', `${ref.host}${base}/${c.id}/attachments/${a.id}/download`);
  }
  return out;
}

/* ---------- Grades ---------- */

export interface GradebookItem {
  /** The gradebook column's ID. */
  id: string;
  name: string;
  /** Points possible (0 when HuskyCT doesn't say). */
  possible: number;
  /** HuskyCT's category title ("Assignment", "Test", "Exam"…), or "". */
  category: string;
  /** ISO date, or null. */
  due: string | null;
  /** The student's score in points, or null while there is none. */
  score: number | null;
  /** HuskyCT's grade status, e.g. "Graded" or "NeedsGrading" (a score can show while it still needs grading). */
  status: string;
  exempt: boolean;
}

interface BbColumn {
  id: string;
  name?: string;
  score?: { possible?: number };
  availability?: { available?: string };
  grading?: { type?: string; due?: string };
  gradebookCategoryId?: string;
  includeInCalculations?: boolean;
}
interface BbGrade {
  columnId: string;
  status?: string;
  score?: number;
  displayGrade?: { scaleType?: string; score?: number };
  exempt?: boolean;
}

/**
 * The student's own gradebook for the course: every column that counts toward the grade, with
 * their score in it. Calculated columns (totals) are left out. Students can read both lists;
 * the score comes in displayGrade (HuskyCT leaves the plain score empty for students).
 */
export async function gradebook(ref: CourseRef, signal?: AbortSignal): Promise<GradebookItem[]> {
  const me = await getJson<{ id: string }>(ref, `${API}/v1/users/me`, signal);
  const base = `${API}/v2/courses/${ref.courseId}/gradebook`;
  const [columns, grades, categories] = await Promise.all([
    getAll<BbColumn>(ref, `${base}/columns?limit=200`, signal),
    getAll<BbGrade>(ref, `${base}/users/${me.id}?limit=200`, signal),
    getAll<{ id: string; title?: string }>(ref, `${API}/v1/courses/${ref.courseId}/gradebook/categories`, signal).catch((e) => {
      if (e instanceof HuskyAuthError) throw e;
      return [];
    }),
  ]);
  const category = new Map(categories.map((c) => [c.id, c.title ?? '']));
  const byColumn = new Map(grades.map((g) => [g.columnId, g]));
  return columns
    .filter((c) => c.availability?.available !== 'No' && c.includeInCalculations !== false && c.grading?.type !== 'Calculated')
    .map((c) => {
      const g = byColumn.get(c.id);
      const shown = g?.displayGrade?.scaleType === 'Score' || g?.displayGrade?.scaleType === undefined ? g?.displayGrade?.score : undefined;
      const score = typeof g?.score === 'number' ? g.score : typeof shown === 'number' ? shown : null;
      return {
        id: c.id,
        name: (c.name ?? '').trim() || 'Untitled',
        possible: c.score?.possible ?? 0,
        category: category.get(c.gradebookCategoryId ?? '') ?? '',
        due: c.grading?.due ?? null,
        score,
        status: g?.status ?? '',
        exempt: !!g?.exempt,
      };
    });
}

const SYLLABUS = /syllab/i;

/**
 * The course's syllabus files: files whose name says "syllabus", or the files in an item or folder
 * named so (the syllabus PDF is usually embedded in a "Syllabus" page). Best guesses first.
 */
export async function findSyllabus(ref: CourseRef, signal?: AbortSignal): Promise<CourseFile[]> {
  const { nodes } = await walkCourse(ref, { signal });
  const named = nodes.filter((n) => !n.folder && (SYLLABUS.test(n.title) || n.path.some((p) => SYLLABUS.test(p)) || SYLLABUS.test(htmlWithFiles(n.content))));
  const { files } = await courseFiles(ref, named, signal);
  const doc = /\.(pdf|docx|txt|md)$/i;
  const rank = (f: CourseFile) => (SYLLABUS.test(f.fileName) ? 0 : 1) + (doc.test(f.fileName) ? 0 : 2);
  return files.filter((f) => doc.test(f.fileName) || SYLLABUS.test(f.fileName)).sort((a, b) => rank(a) - rank(b));
}
