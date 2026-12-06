// One-time migration from the zyBooks-only layout (everything keyed by book code) to
// classes ("spaces"). Each zyBooks book found in storage becomes a class whose one
// source is that book, because that's what the data is; nothing is deleted until its
// copy is written. New classes never default to zyBooks.

import type { Space } from './spaces';
import type { UnitMeta } from './storage';

/** Where units were kept in chrome.storage, before the vault (vaultMigration.ts moves them). */
export const indexKey = (space: string) => `space:${space}:index`;
export const unitStorageKey = (space: string, unit: string) => `space:${space}:unit:${unit}`;

export const SCHEMA_KEY = 'schema:version';
export const SCHEMA_VERSION = 2;

interface OldMeta {
  book: string;
  chapter: number;
  section: number;
  title: string;
  fetchedAt: string;
}

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40) || 'class';

export const migratedSpaceId = (book: string) => `class-${slug(book)}`;

/** What to write and remove to move `data` (all of storage) to the class layout. Pure, for tests. */
export function planMigration(data: Record<string, unknown>): { set: Record<string, unknown>; remove: string[] } {
  const set: Record<string, unknown> = {};
  const remove: string[] = [];
  const books = new Set<string>();

  const index = (data['library:index'] ?? []) as OldMeta[];
  for (const m of index) books.add(m.book);
  for (const k of Object.keys(data)) {
    const m = /^(?:ai:problems|ai:summaries|progress):(.+)$/.exec(k);
    if (m) books.add(m[1]!);
  }

  const spaces: Space[] = [...books].sort().map((book) => ({
    id: migratedSpaceId(book),
    name: book,
    createdAt: new Date().toISOString(),
    sources: [{ id: 'zybooks', kind: 'zybooks', name: 'zyBooks', config: { book, spec: '' }, lastSync: null }],
  }));

  // Units.
  const metas = new Map<string, UnitMeta[]>();
  for (const m of index) {
    const oldKey = `library:section:${m.book}:${m.chapter}.${m.section}`;
    const old = data[oldKey] as (OldMeta & { raw: unknown }) | undefined;
    if (!old) continue;
    const space = migratedSpaceId(m.book);
    const meta: UnitMeta = {
      space,
      unit: `${m.chapter}.${m.section}`,
      title: m.title,
      source: 'zybooks',
      order: m.chapter * 1000 + m.section,
      fetchedAt: m.fetchedAt,
      zy: { book: m.book, chapter: m.chapter, section: m.section },
    };
    set[unitStorageKey(space, meta.unit)] = { meta, format: 'zybooks', raw: old.raw };
    metas.set(space, [...(metas.get(space) ?? []), meta]);
    remove.push(oldKey);
  }
  for (const [space, list] of metas) set[indexKey(space)] = list;
  if ('library:index' in data) remove.push('library:index');

  // Generated problems, summaries and practice history: same content, keyed by class.
  for (const book of books) {
    const space = migratedSpaceId(book);
    const problems = data[`ai:problems:${book}`] as Record<string, Record<string, unknown>[]> | undefined;
    if (problems) {
      set[`ai:problems:${space}`] = Object.fromEntries(
        Object.entries(problems).map(([label, list]) => [label, list.map(({ book: _b, ...p }) => ({ ...p, space }))]),
      );
      remove.push(`ai:problems:${book}`);
    }
    const summaries = data[`ai:summaries:${book}`] as Record<string, Record<string, unknown>> | undefined;
    if (summaries) {
      set[`ai:summaries:${space}`] = Object.fromEntries(Object.entries(summaries).map(([k, { book: _b, ...s }]) => [k, { ...s, space }]));
      remove.push(`ai:summaries:${book}`);
    }
    if (data[`progress:${book}`]) {
      set[`progress:${space}`] = data[`progress:${book}`];
      remove.push(`progress:${book}`);
    }
  }

  // Cheat sheets didn't record a book: attach each to the class holding its sections.
  const sheets = (data.cheatsheets ?? []) as { sections?: string[]; space?: string }[];
  if (sheets.some((s) => !s.space)) {
    if (!spaces.length) spaces.push({ id: 'class-my-class', name: 'My class', createdAt: new Date().toISOString(), sources: [] });
    const unitsOf = (space: string) => new Set((metas.get(space) ?? []).map((m) => m.unit));
    set.cheatsheets = sheets.map((s) => {
      if (s.space) return s;
      const home = spaces.find((sp) => (s.sections ?? []).length > 0 && (s.sections ?? []).every((u) => unitsOf(sp.id).has(u))) ?? spaces[0]!;
      return { ...s, space: home.id };
    });
  }

  const existing = (data.spaces ?? []) as Space[];
  set.spaces = [...existing, ...spaces.filter((s) => !existing.some((e) => e.id === s.id))];
  if (spaces[0] && !data['space:current']) set['space:current'] = spaces[0].id;
  set[SCHEMA_KEY] = SCHEMA_VERSION;
  return { set, remove: remove.filter((k) => !(k in set)) };
}

let running: Promise<void> | null = null;

/** Migrates storage once; safe to call from every extension page and the service worker. */
export function ensureMigrated(): Promise<void> {
  running ??= (async () => {
    const run = async () => {
      const version = (await chrome.storage.local.get(SCHEMA_KEY))[SCHEMA_KEY] as number | undefined;
      if ((version ?? 1) >= SCHEMA_VERSION) return;
      const data = await chrome.storage.local.get(null);
      const { set, remove } = planMigration(data);
      await chrome.storage.local.set(set); // copies first, then the old keys go
      if (remove.length) await chrome.storage.local.remove(remove);
    };
    // The app and the service worker may start at the same time: one migrates, the other waits.
    if (typeof navigator !== 'undefined' && navigator.locks) await navigator.locks.request('pluset-migrate', run);
    else await run();
  })().catch((e: unknown) => {
    running = null;
    throw e;
  });
  return running;
}
