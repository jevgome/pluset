// Capturing zyBooks sections into a class (no UI, so the service worker can use it
// for the on-page Show answer buttons too).

import { zyLabel, type Section } from '../core/model';
import { normalizeSectionResponse } from '../core/normalize';
import { listSpaces, newId, saveSpace, type Space } from '../core/spaces';
import { listUnits, loadUnit, saveZyUnit, uniqueLabel, type UnitMeta } from '../core/storage';
import { fetchSectionRaw } from '../zybooks/api';

export interface ZyConfig {
  /** zyBooks book code, e.g. "UCONNME2250VivonaFall2026". */
  book: string;
  /** Sections to capture: "8.5", "8.1-8.4", "8" for a whole chapter (src/core/sectionSpec.ts). */
  spec: string;
}

/** Finds an already-captured zyBooks section in any class. */
export async function findZyUnit(book: string, chapter: number, section: number): Promise<{ meta: UnitMeta; section: Section } | null> {
  for (const space of await listSpaces()) {
    const meta = (await listUnits(space.id)).find((m) => m.zy?.book === book && m.zy.chapter === chapter && m.zy.section === section);
    if (meta) {
      const s = await loadUnit(space.id, meta.unit);
      if (s) return { meta, section: s };
    }
  }
  return null;
}

/**
 * Captures one section into `space` (source `sourceId`). Recapturing keeps the unit's
 * label; a new section gets "8.5", or "8.5 (2)" if another source already uses it.
 */
export async function captureZySection(space: string, sourceId: string, book: string, chapter: number, section: number, tokens: string[]): Promise<{ meta: UnitMeta; section: Section }> {
  const raw = await fetchSectionRaw(book, chapter, section, tokens);
  const probe = normalizeSectionResponse(raw, book); // validates the response shape
  const ch = probe.chapter || chapter;
  const sec = probe.section || section;
  const units = await listUnits(space);
  const existing = units.find((m) => m.zy?.book === book && m.zy.chapter === ch && m.zy.section === sec);
  const meta: UnitMeta = {
    space,
    unit: existing?.unit ?? uniqueLabel(zyLabel(ch, sec), units.map((m) => m.unit)),
    title: probe.title,
    source: sourceId,
    order: ch * 1000 + sec,
    fetchedAt: new Date().toISOString(),
    zy: { book, chapter: ch, section: sec },
  };
  await saveZyUnit(meta, raw);
  return { meta, section: normalizeSectionResponse(raw, book, { space, source: sourceId, unit: meta.unit }) };
}

/** The class whose zyBooks source is `book`, creating one (named after the book) if none has it. */
export async function spaceForBook(book: string): Promise<{ space: Space; sourceId: string }> {
  for (const space of await listSpaces()) {
    const src = space.sources.find((s) => s.kind === 'zybooks' && (s.config as Partial<ZyConfig>).book === book);
    if (src) return { space, sourceId: src.id };
  }
  const sourceId = newId('zybooks');
  const space: Space = {
    id: newId('class'),
    name: book,
    createdAt: new Date().toISOString(),
    sources: [{ id: sourceId, kind: 'zybooks', name: 'zyBooks', config: { book, spec: '' } satisfies ZyConfig, lastSync: null }],
  };
  await saveSpace(space);
  return { space, sourceId };
}
