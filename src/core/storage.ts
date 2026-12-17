// Each class's units, in Pluset's folder in the vault (layout.ts): a small listing file per unit
// (units/) and its content (content/), so listing a class doesn't read every unit.
//
// zyBooks units keep the raw zyBooks response and are normalized on read, so parser
// improvements apply to sections captured earlier without refetching. Units from
// other sources are stored already normalized.

import { readJson, writeJson } from './dataStore';
import { paths } from './layout';
import type { Section } from './model';
import { normalizeSectionResponse } from './normalize';
import { dataStore, serializer } from './store';

export interface UnitMeta {
  space: string;
  /** Label, unique within the class (also its file name). */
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
  /**
   * The folders it sits in within its source, outermost first (HuskyCT folders, the vault's
   * folders or the index note's headings, OneNote's section): shown as a tree in the library.
   */
  folder?: string[];
  /** How far it's nested under the item before it (OneNote subpages: 1, 2). */
  depth?: number;
}

/** A unit's content file. */
export type UnitContent = { format: 'zybooks'; raw: unknown } | { format: 'section'; section: Section };

export function compareUnits(a: UnitMeta, b: UnitMeta) {
  return a.source.localeCompare(b.source) || a.order - b.order || a.unit.localeCompare(b.unit, undefined, { numeric: true });
}

const isMeta = (m: unknown): m is UnitMeta => typeof (m as UnitMeta)?.unit === 'string' && typeof (m as UnitMeta)?.source === 'string';

export async function listUnits(space: string): Promise<UnitMeta[]> {
  const files = await dataStore().readJsonDir(paths.unitsDir(space));
  // The file is what counts: a listing copied in from another class (or by hand) still belongs here.
  return files
    .map((f) => f.data)
    .filter(isMeta)
    .map((m) => ({ ...m, space }))
    .sort(compareUnits);
}

const serialized = serializer();

/** Content first, then the listing: a unit is listed only once its content is there. */
async function writeUnit(meta: UnitMeta, content: UnitContent): Promise<void> {
  await writeJson(dataStore(), paths.unitContent(meta.space, meta.unit), content);
  await writeJson(dataStore(), paths.unitMeta(meta.space, meta.unit), meta);
}

/** Saves a captured zyBooks section (raw response) as a unit. */
export const saveZyUnit = (meta: UnitMeta, raw: unknown) => serialized(() => writeUnit(meta, { format: 'zybooks', raw }));

/** Saves a unit from any other source. */
export const saveSectionUnit = (meta: UnitMeta, section: Section) =>
  serialized(() => writeUnit(meta, { format: 'section', section: { ...section, space: meta.space, unit: meta.unit, source: meta.source } }));

/** Changes a unit's listing details (e.g. its position) without touching its content. */
export const updateUnitMeta = (space: string, unit: string, patch: Partial<Pick<UnitMeta, 'order' | 'title' | 'folder' | 'depth'>>) =>
  serialized(async () => {
    const meta = await readJson<UnitMeta>(dataStore(), paths.unitMeta(space, unit));
    if (meta) await writeJson(dataStore(), paths.unitMeta(space, unit), { ...meta, ...patch });
  });

/** The unit as a Section, or null if it's missing or unreadable. */
export async function loadUnit(space: string, unit: string): Promise<Section | null> {
  const [meta, content] = await Promise.all([
    readJson<UnitMeta>(dataStore(), paths.unitMeta(space, unit)),
    readJson<UnitContent>(dataStore(), paths.unitContent(space, unit)),
  ]);
  if (!meta || !content) return null;
  if (content.format === 'section') return { ...content.section, space, unit, source: meta.source };
  return normalizeSectionResponse(content.raw, meta.zy?.book ?? '', { space, source: meta.source, unit });
}

/** Listing first, so a unit never shows without its content. */
export const deleteUnit = (space: string, unit: string) =>
  serialized(async () => {
    await dataStore().remove(paths.unitMeta(space, unit));
    await dataStore().remove(paths.unitContent(space, unit));
  });

/** Removes every unit of a class. */
export const deleteSpaceUnits = (space: string) =>
  serialized(async () => {
    await dataStore().remove(paths.unitsDir(space));
    await dataStore().remove(paths.contentDir(space));
  });

/**
 * A label for a new unit that doesn't clash with the class's other units: `wanted`,
 * else `wanted (2)`, `wanted (3)`... A unit being replaced may keep its own label.
 */
export function uniqueLabel(wanted: string, taken: Iterable<string>): string {
  const base = wanted.replace(/\s+/g, ' ').trim().slice(0, 48) || 'Untitled';
  // Ignoring case: each label is a file name, and Windows, macOS and iOS treat "A" and "a" as one file.
  const used = new Set([...taken].map((t) => t.toLowerCase()));
  if (!used.has(base.toLowerCase())) return base;
  for (let n = 2; ; n++) if (!used.has(`${base} (${n})`.toLowerCase())) return `${base} (${n})`;
}
