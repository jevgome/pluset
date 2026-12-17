// HuskyCT with a login of Pluset's own (Obsidian), and the hourly sync both apps take turns at.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { memoryStore } from '../src/core/dataStore';
import { getSpace, saveSpace, type Space } from '../src/core/spaces';
import { useDataStore } from '../src/core/store';
import { HuskyAuthError, myCourses, signedIn, useHuskyAccess } from '../src/huskyct/api';
import { syncDue } from '../src/sources/dueSync';
import { markSynced, syncedWithin } from '../src/sources/syncLock';
import type { SourceAdapter, SyncResult } from '../src/sources/types';
import { parseSetCookie, userAgent } from '../obsidian/electronSession';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('Pluset’s own HuskyCT session', () => {
  it('reads Set-Cookie headers, keeping a browser-session cookie a week', () => {
    const now = Date.UTC(2026, 11, 14);
    expect(parseSetCookie('BbRouter=expires:123,id:abc; Path=/; Secure; HttpOnly; SameSite=None', 'https://lms.uconn.edu/x', now)).toEqual({
      url: 'https://lms.uconn.edu/x',
      name: 'BbRouter',
      value: 'expires:123,id:abc',
      path: '/',
      secure: true,
      httpOnly: true,
      sameSite: 'no_restriction',
      expirationDate: now / 1000 + 7 * 24 * 3600,
    });
    expect(parseSetCookie('a=b; Domain=uconn.edu; Max-Age=60', 'https://lms.uconn.edu/', now)).toMatchObject({ domain: '.uconn.edu', expirationDate: now / 1000 + 60 });
    expect(parseSetCookie('a=b; Expires=Wed, 16 Dec 2026 00:00:00 GMT', 'https://lms.uconn.edu/', now)?.expirationDate).toBe(Date.UTC(2026, 11, 16) / 1000);
    expect(parseSetCookie('novalue', 'https://lms.uconn.edu/', now)).toBeNull();
  });

  it('looks like plain Chrome to sign-in pages', () => {
    expect(userAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) obsidian/1.15.1 Chrome/132.0.6834.210 Electron/34.2.0 Safari/537.36')).toBe(
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/132.0.6834.210 Safari/537.36',
    );
  });
});

describe('HuskyCT through another way of fetching', () => {
  it('lists the student’s courses, most recently opened first, and says when the login is gone', async () => {
    const seen: string[] = [];
    let loggedIn = true;
    useHuskyAccess({
      loginHint: 'Sign in again here.',
      fetch: async (url) => {
        seen.push(url);
        if (!loggedIn) return new Response('<html>login</html>', { headers: { 'content-type': 'text/html' } });
        if (url.endsWith('/users/me')) return json({ id: 'me' });
        return json({
          results: [
            { courseId: '_1_1', lastAccessed: '2026-09-01T00:00:00Z', course: { id: '_1_1', courseId: 'OLD-101', name: 'Old', availability: { available: 'Yes' } } },
            { courseId: '_2_1', lastAccessed: '2026-12-01T00:00:00Z', course: { id: '_2_1', courseId: 'ME3253-001', name: 'Fluids', availability: { available: 'Yes' } } },
            { courseId: '_3_1', course: { id: '_3_1', courseId: 'HIDDEN', name: 'Hidden', availability: { available: 'No' } } },
          ],
        });
      },
    });
    expect(await myCourses()).toEqual([
      { id: '_2_1', name: 'Fluids', code: 'ME3253-001' },
      { id: '_1_1', name: 'Old', code: 'OLD-101' },
    ]);
    expect(seen[0]).toBe('https://lms.uconn.edu/learn/api/public/v1/users/me/courses?expand=course&limit=100');
    expect(await signedIn()).toBe(true);
    loggedIn = false;
    expect(await signedIn()).toBe(false);
    expect(new HuskyAuthError().message).toContain('Sign in again here.');
  });
});

describe('the hourly sync of due sources', () => {
  const hourAgo = () => new Date(Date.now() - 60 * 60_000).toISOString();
  const space = (): Space => ({
    id: 'c1',
    name: 'ME 3253',
    createdAt: '',
    sources: [
      { id: 'h-old', kind: 'huskyct', name: 'HuskyCT', config: {}, lastSync: hourAgo() },
      { id: 'h-fresh', kind: 'huskyct', name: 'HuskyCT 2', config: {}, lastSync: new Date().toISOString() },
      { id: 'h-never', kind: 'huskyct', name: 'HuskyCT 3', config: {}, lastSync: null },
      { id: 'o-old', kind: 'onenote', name: 'OneNote', config: {}, lastSync: hourAgo() },
      { id: 'z', kind: 'zybooks', name: 'zyBooks', config: {}, lastSync: hourAgo() },
    ],
  });
  beforeEach(async () => {
    useDataStore(memoryStore());
    await saveSpace(space());
  });

  const adapter = (kind: string, result: () => SyncResult, ran: string[]): SourceAdapter =>
    ({
      kind,
      label: kind,
      sync: async ({ source }: { source: { id: string } }) => (ran.push(source.id), result()),
    }) as unknown as SourceAdapter;

  it('syncs only what was synced before and not lately, and records it', async () => {
    const ran: string[] = [];
    const adapters: Record<string, SourceAdapter> = {
      huskyct: adapter('huskyct', () => ({ added: 1, updated: 0, failed: [] }), ran),
      onenote: adapter('onenote', () => ({ added: 0, updated: 0, failed: [], unchanged: 3 }), ran),
      zybooks: adapter('zybooks', () => ({ added: 9, updated: 0, failed: [] }), ran),
    };
    const res = await syncDue((k) => adapters[k]!, 50 * 60_000);
    expect(ran).toEqual(['h-old', 'o-old']);
    expect(res).toEqual({ changed: 1, needsLogin: [] });
    const after = await getSpace('c1');
    for (const id of ['h-old', 'o-old']) expect(syncedWithin(after!.sources.find((s) => s.id === id)!.lastSync, 60_000)).toBe(true);
  });

  it('reports a login that ran out, leaves syncing elsewhere alone, and carries on after a failure', async () => {
    const ran: string[] = [];
    const adapters: Record<string, SourceAdapter> = {
      huskyct: adapter('huskyct', () => ({ added: 0, updated: 0, failed: [], needsLogin: true }), ran),
      onenote: { ...adapter('onenote', () => ({ added: 0, updated: 0, failed: [] }), ran), syncsElsewhere: 'on Windows' },
    };
    const before = (await getSpace('c1'))!.sources.find((s) => s.id === 'h-old')!.lastSync;
    const res = await syncDue((k) => adapters[k] ?? ({ kind: k, label: k } as SourceAdapter), 50 * 60_000);
    expect(ran).toEqual(['h-old']);
    expect(res.needsLogin).toEqual(['huskyct (ME 3253)']);
    // Not counted as synced: the next check tries again.
    expect((await getSpace('c1'))!.sources.find((s) => s.id === 'h-old')!.lastSync).toBe(before);
  });

  it('skips a source the other app synced meanwhile', async () => {
    const ran: string[] = [];
    const adapters: Record<string, SourceAdapter> = {
      // While HuskyCT syncs, the other app syncs OneNote (the time lands in the shared vault).
      huskyct: adapter('huskyct', () => (void markSynced('c1', 'o-old'), { added: 0, updated: 0, failed: [], unchanged: 1 }), ran),
      onenote: adapter('onenote', () => ({ added: 0, updated: 0, failed: [] }), ran),
    };
    await syncDue((k) => adapters[k]!, 50 * 60_000);
    expect(ran).toEqual(['h-old']);
  });
});
