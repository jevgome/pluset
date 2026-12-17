// Fetches section content from zyserver.zybooks.com using the user's existing login.
// We don't know yet exactly how zyBooks authenticates API calls, so we try the
// plausible methods in order and remember the first one that works.

const API = 'https://zyserver.zybooks.com/v1';

type AuthMethod = 'cookie' | 'bearer' | 'query';
const METHODS: AuthMethod[] = ['cookie', 'bearer', 'query'];

export class NotFoundError extends Error {}
export class AuthError extends Error {
  constructor() {
    super('zyBooks rejected the request. Make sure you are logged in at learn.zybooks.com, then click "Connect" again.');
  }
}

let workingMethod: AuthMethod | null = null;
/** What zyBooks answered to each way of asking, at the last request that failed (for error messages). */
let lastTried = '';
export const lastAttempts = () => lastTried;

export const sectionUrl = (book: string, chapter: number, section: number) =>
  `${API}/zybook/${encodeURIComponent(book)}/chapter/${chapter}/section/${section}`;

/** How requests reach zyserver: the browser's fetch, or in Obsidian its own (obsidian/zybooksSession.ts). */
export type ZyFetch = (url: string, init: { credentials: RequestCredentials; headers?: Record<string, string> }) => Promise<Response>;
let zyFetch: ZyFetch = (url, init) => fetch(url, init);
export function useZyFetch(f: ZyFetch): void {
  zyFetch = f;
}

async function request(url: string, method: AuthMethod, token: string | undefined): Promise<Response | null> {
  if (method !== 'cookie' && !token) return null;
  const init: Parameters<ZyFetch>[1] = { credentials: method === 'cookie' ? 'include' : 'omit' };
  let target = url;
  if (method === 'bearer') init.headers = { Authorization: `Bearer ${token}` };
  if (method === 'query') target += `${url.includes('?') ? '&' : '?'}auth_token=${encodeURIComponent(token ?? '')}`;
  return zyFetch(target, init);
}

/** GETs a zyserver URL and returns parsed JSON with `success: true`. */
export async function zyGet(url: string, tokens: string[]): Promise<unknown> {
  const attempts: [AuthMethod, string | undefined][] = [];
  const order = workingMethod ? [workingMethod, ...METHODS.filter((m) => m !== workingMethod)] : METHODS;
  for (const m of order) {
    if (m === 'cookie') attempts.push([m, undefined]);
    else for (const t of tokens) attempts.push([m, t]);
  }

  let sawNotFound = false;
  const tried: string[] = [];
  for (const [method, token] of attempts) {
    const res = await request(url, method, token);
    if (!res) continue;
    tried.push(`${method === 'cookie' ? 'browser cookies' : `login token (${method})`}: HTTP ${res.status}`);
    if (res.status === 401 || res.status === 403) continue;
    // A 404 counts only with the login token: without it, zyBooks may answer 404 for a book it won't show.
    if (res.status === 404) {
      if (method !== 'cookie' || !tokens.length) sawNotFound = true;
      continue;
    }
    if (!res.ok) throw new Error(`zyBooks returned HTTP ${res.status}.`);
    const body = (await res.json()) as { success?: boolean; error?: { message?: string } };
    if (body?.success !== true) {
      // zyBooks reports auth problems in the body too; try the next method.
      tried[tried.length - 1] += ` (${body?.error?.message ?? 'not successful'})`;
      continue;
    }
    workingMethod = method;
    return body;
  }
  lastTried = tried.join('; ');
  if (sawNotFound) throw new NotFoundError('Not found.');
  throw new AuthError();
}

/**
 * A section's content ({ success, section: { content_resources, ... } }). zyBooks fetches a section
 * by the course book's ID and the section's ID (/v1/zybook/370233/section/29963380), both from the
 * book's table of contents; the older address by book code, chapter and section is the fallback.
 */
export async function fetchSectionRaw(book: string, chapter: number, section: number, tokens: string[]) {
  const toc = await bookContents(book, tokens).catch(() => null);
  const s = toc?.chapters.find((c) => c.number === chapter)?.sections.find((x) => x.number === section);
  const id = num(s?.raw.canonical_section_id);
  if (toc?.zybookId && id) return zyGet(`${API}/zybook/${toc.zybookId}/section/${id}`, tokens);
  if (toc && id) throw new Error(`zyBooks’s table of contents doesn’t give the course book’s ID, which section addresses need (the book’s fields: ${toc.fields})`);
  return zyGet(sectionUrl(book, chapter, section), tokens);
}

export const authMethodInUse = () => workingMethod;

export interface BookChapter {
  number: number;
  title: string;
  sections: { number: number; title: string; raw: Record<string, unknown> }[];
}

const num = (v: unknown) => (typeof v === 'number' && v > 0 ? v : typeof v === 'string' && /^\d+$/.test(v) && Number(v) > 0 ? Number(v) : null);

/**
 * The book's table of contents: its chapters and their sections, in the book's order, with the
 * numbers its addresses use (a course's book may not start at chapter 1). Throws as zyGet does.
 */
export async function fetchBookChapters(book: string, tokens: string[]): Promise<BookChapter[]> {
  return (await bookContents(book, tokens)).chapters;
}

interface Contents {
  zybookId: number | null;
  chapters: BookChapter[];
  /** The book's fields (names; numbers with their values), for error messages. */
  fields: string;
}

/** Tables of contents read lately, by book code: a sync asks for each section of one book in a row. */
const contentsCache = new Map<string, { at: number; value: Promise<Contents> }>();
const CONTENTS_FRESH_MS = 10 * 60_000;

/** The book's table of contents, and the course book's ID that zyBooks's section addresses use. */
function bookContents(book: string, tokens: string[]): Promise<Contents> {
  const cached = contentsCache.get(book);
  if (cached && Date.now() - cached.at < CONTENTS_FRESH_MS) return cached.value;
  const value = readContents(book, tokens);
  contentsCache.set(book, { at: Date.now(), value });
  value.catch(() => contentsCache.delete(book));
  return value;
}

async function readContents(book: string, tokens: string[]): Promise<Contents> {
  const body = (await zyGet(`${API}/zybooks?zybooks=${encodeURIComponent(JSON.stringify([book]))}`, tokens)) as { zybooks?: Record<string, unknown>[] };
  const info = body.zybooks?.[0];
  const chapters = info?.chapters;
  if (!Array.isArray(chapters)) throw new Error('zyBooks’s table of contents for this book had no chapters.');
  const fields = Object.entries(info ?? {})
    .map(([k, v]) => (typeof v === 'number' ? `${k}=${v}` : k))
    .join(', ');
  return { zybookId: num(info?.zybook_id) ?? num(info?.id), chapters: parseChapters(chapters), fields };
}

function parseChapters(chapters: unknown[]): BookChapter[] {
  return chapters.flatMap((c): BookChapter[] => {
    const ch = c as { number?: unknown; title?: unknown; sections?: unknown[] };
    const number = num(ch.number);
    if (number === null) return [];
    const sections = (Array.isArray(ch.sections) ? ch.sections : []).flatMap((x) => {
      const s = x as { number?: unknown; canonical_section_number?: unknown; title?: unknown; hidden?: unknown };
      const n = num(s.number) ?? num(s.canonical_section_number);
      return n === null || s.hidden === true ? [] : [{ number: n, title: typeof s.title === 'string' ? s.title : '', raw: s as Record<string, unknown> }];
    });
    return [{ number, title: typeof ch.title === 'string' ? ch.title : '', sections }];
  });
}
