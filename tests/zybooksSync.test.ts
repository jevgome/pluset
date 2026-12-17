import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthError, NotFoundError, type BookChapter } from '../src/zybooks/api';

// The book zyBooks has: chapter number → how many sections. Like a course's book, it may not start at 1.
let book: Record<number, number> = {};
/** The table of contents zyBooks gives, or an error. */
let contents: BookChapter[] | Error = new Error('no table of contents');
let captured: string[] = [];
let failAt: string | null = null;
let tokens = ['t'];

vi.mock('../src/zybooks/session', () => ({
  findZySession: async () => ({ book: 'B', tokens, tabId: 1 }),
  zyRequestsInTab: async () => ['/v1/zybook/B/section/900/content'],
}));
vi.mock('../src/zybooks/api', async (actual) => ({
  ...(await actual<typeof import('../src/zybooks/api')>()),
  fetchBookChapters: async () => {
    if (contents instanceof Error) throw contents;
    return contents;
  },
  lastAttempts: () => 'login token (bearer): HTTP 404',
}));
vi.mock('../src/sources/zybooksCapture', () => ({
  captureZySection: async (_s: string, _id: string, _b: string, ch: number, sec: number) => {
    if (failAt === `${ch}.${sec}`) throw new AuthError();
    if (sec > (book[ch] ?? 0)) throw new NotFoundError('Not found.');
    captured.push(`${ch}.${sec}`);
    return { meta: { unit: `${ch}.${sec}`, title: '' } };
  },
}));
vi.useFakeTimers({ toFake: ['setTimeout'] });
const { zybooksAdapter } = await import('../src/sources/zybooks');

const sync = (code = 'B') => {
  const p = zybooksAdapter.sync!({ space: { id: 'c1' }, source: { id: 'z', config: { book: code } }, onProgress: () => {}, signal: new AbortController().signal } as never);
  void vi.runAllTimersAsync();
  return p;
};
const chapter = (number: number, n: number): BookChapter => ({ number, title: `Ch ${number}`, sections: Array.from({ length: n }, (_, i) => ({ number: i + 1, title: '', raw: { id: 900 + i, canonical_section_number: i + 1, title: 'x' } })) });

beforeEach(() => {
  book = { 1: 3, 2: 2 };
  contents = new Error('no table of contents');
  captured = [];
  failAt = null;
  tokens = ['t'];
});

describe('syncing a zyBooks book', () => {
  it('captures what the table of contents lists, however the chapters are numbered', async () => {
    book = { 3: 2, 4: 1 };
    contents = [chapter(3, 2), chapter(4, 1)];
    const res = await sync();
    expect(captured).toEqual(['3.1', '3.2', '4.1']);
    expect(res.added).toBe(3);
    expect(res.failed).toEqual([]);
  });

  it('stops after the first few sections all fail, and shows how the zyBooks page asked for them', async () => {
    book = {};
    contents = [chapter(1, 5), chapter(2, 5)];
    const res = await sync();
    expect(res.failed).toHaveLength(3);
    expect(res.message).toMatch(/won’t return them/);
    expect(res.message).toMatch(/\/v1\/zybook\/B\/section\/900\/content/);
    expect(res.message).toMatch(/id=900, canonical_section_number=1, title/);
  });

  it('without a table of contents, captures every section of every chapter, then stops', async () => {
    const res = await sync();
    expect(captured).toEqual(['1.1', '1.2', '1.3', '2.1', '2.2']);
    expect(res.failed).toEqual([]);
  });

  it('without a table of contents, finds a book that starts past chapter 1', async () => {
    book = { 6: 2, 7: 1 };
    await sync();
    expect(captured).toEqual(['6.1', '6.2', '7.1']);
  });

  it('says what zyBooks answered when it has no chapters at all', async () => {
    book = {};
    const res = await sync();
    expect(captured).toEqual([]);
    expect(res.message).toMatch(/no chapters for “B”.*no table of contents.*HTTP 404/);
  });

  it('asks for the book code first', async () => {
    expect((await sync('')).needsSetup).toBe(true);
  });

  it('says so when the open zyBooks tab has no login, without asking zyBooks', async () => {
    tokens = [];
    const res = await sync();
    expect(captured).toEqual([]);
    expect(res.message).toMatch(/couldn’t find your zyBooks login/);
  });

  it('stops when zyBooks wants a login', async () => {
    failAt = '1.2';
    const res = await sync();
    expect(captured).toEqual(['1.1']);
    expect(res.failed[0]).toMatch(/logged in/);
  });
});
