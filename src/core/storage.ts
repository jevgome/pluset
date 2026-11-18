// Local library of each class's units, stored with chrome.storage.local
// (the "unlimitedStorage" permission lifts the 10 MB quota).
//
// zyBooks units keep the raw zyBooks response and are normalized on read, so parser
// improvements apply to sections captured earlier without refetching. Units from
// other sources are stored already normalized.

import type { Section } from './model';
import { normalizeSectionResponse } from './normalize';

export interface UnitMeta {
  space: string;
  /** Label, unique within the class (also the storage key). */
  unit: string;
  title: string;
  /** Source ID within the class. */
  source: string;
  /** Sort position within its source (zyBooks: chapter * 1000 + section). */
  order: number;
  fetchedAt: string;
  /** zyBooks units: where it came from, for recapturing and the on-page buttons. */
  zy?: { book: string; chapter: number; section: number };
  /** Units from files a source re-reads (markdown folder): which file, and a fingerprint to spot edits. */
  origin?: { key: string; version: string };
}

type StoredUnit = { meta: UnitMeta } & ({ format: 'zybooks'; raw: unknown } | { format: 'section'; section: Section });

export const indexKey = (space: string) => `space:${space}:index`;
export const unitStorageKey = (space: string, unit: string) => `space:${space}:unit:${unit}`;

export function compareUnits(a: UnitMeta, b: UnitMeta) {
  return a.source.localeCompare(b.source) || a.order - b.order || a.unit.localeCompare(b.unit, undefined, { numeric: true });
}

export async function listUnits(space: string): Promise<UnitMeta[]> {
  const got = await chrome.storage.local.get(indexKey(space));
  return [...((got[indexKey(space)] ?? []) as UnitMeta[])].sort(compareUnits);
}

let chain: Promise<unknown> = Promise.resolve();
function serialized<T>(fn: () => Promise<T>): Promise<T> {
  const next = chain.then(fn);
  chain = next.catch(() => {});
  return next;
}

async function writeUnit(record: StoredUnit): Promise<void> {
  const { space, unit } = record.meta;
  const index = (await listUnits(space)).filter((m) => m.unit !== unit);
  index.push(record.meta);
  await chrome.storage.local.set({ [unitStorageKey(space, unit)]: record, [indexKey(space)]: index });
}

/** Saves a captured zyBooks section (raw response) as a unit. */
export const saveZyUnit = (meta: UnitMeta, raw: unknown) => serialized(() => writeUnit({ meta, format: 'zybooks', raw }));

/** Saves a unit from any other source. */
export const saveSectionUnit = (meta: UnitMeta, section: Section) =>
  serialized(() => writeUnit({ meta, format: 'section', section: { ...section, space: meta.space, unit: meta.unit, source: meta.source } }));

/** Changes a unit's listing details (e.g. its position) without touching its content. */
export const updateUnitMeta = (space: string, unit: string, patch: Partial<Pick<UnitMeta, 'order' | 'title'>>) =>
  serialized(async () => {
    const key = unitStorageKey(space, unit);
    const rec = (await chrome.storage.local.get(key))[key] as StoredUnit | undefined;
    if (!rec) return;
    const meta = { ...rec.meta, ...patch };
    const index = (await listUnits(space)).map((m) => (m.unit === unit ? meta : m));
    await chrome.storage.local.set({ [key]: { ...rec, meta }, [indexKey(space)]: index });
  });

/** The unit as a Section, or null if it's missing or unreadable. */
export async function loadUnit(space: string, unit: string): Promise<Section | null> {
  const key = unitStorageKey(space, unit);
  const rec = (await chrome.storage.local.get(key))[key] as StoredUnit | undefined;
  if (!rec) return null;
  if (rec.format === 'section') return rec.section;
  const zy = rec.meta.zy;
  return normalizeSectionResponse(rec.raw, zy?.book ?? '', { space, source: rec.meta.source, unit });
}

export const deleteUnit = (space: string, unit: string) =>
  serialized(async () => {
    const index = (await listUnits(space)).filter((m) => m.unit !== unit);
    await chrome.storage.local.remove(unitStorageKey(space, unit));
    await chrome.storage.local.set({ [indexKey(space)]: index });
  });

/** Removes every unit of a class. */
export const deleteSpaceUnits = (space: string) =>
  serialized(async () => {
    const index = await listUnits(space);
    await chrome.storage.local.remove([...index.map((m) => unitStorageKey(space, m.unit)), indexKey(space)]);
  });

/**
 * A label for a new unit that doesn't clash with the class's other units: `wanted`,
 * else `wanted (2)`, `wanted (3)`... A unit being replaced may keep its own label.
 */
export function uniqueLabel(wanted: string, taken: Iterable<string>): string {
  const base = wanted.replace(/\s+/g, ' ').trim().slice(0, 48) || 'Untitled';
  const used = new Set(taken);
  if (!used.has(base)) return base;
  for (let n = 2; ; n++) if (!used.has(`${base} (${n})`)) return `${base} (${n})`;
}
