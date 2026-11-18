// "Add files": brings files or pasted text into a class as units of its "Added files"
// source (created on first use). Adding a file with the same name again replaces it.

import { deleteAssets } from '../core/assets';
import { normalizeSectionResponse } from '../core/normalize';
import { newId, updateSpace, type Space, type SourceConfig } from '../core/spaces';
import { listUnits, loadUnit, saveSectionUnit, saveZyUnit, uniqueLabel, type UnitMeta } from '../core/storage';
import type { Section } from '../core/model';
import { fileToUnit, textToUnit, type FileUnit } from './fileUnits';

export interface ImportResult {
  added: string[];
  replaced: string[];
  failed: string[];
}

async function filesSource(space: Space): Promise<SourceConfig> {
  const existing = space.sources.find((s) => s.kind === 'files');
  if (existing) return existing;
  const source: SourceConfig = { id: newId('files'), kind: 'files', name: 'Added files', config: {}, lastSync: null };
  await updateSpace(space.id, (s) => ({ ...s, sources: [...s.sources, source] }));
  space.sources.push(source);
  return source;
}

/** Image URLs a stored unit uses (to clean up its assets when it's replaced). */
const unitAssets = (s: Section | null) => (s?.blocks ?? []).flatMap((b) => ('body' in b ? b.body.images.map((i) => i.url ?? '') : []));

async function store(space: Space, source: SourceConfig, unit: FileUnit, res: ImportResult): Promise<void> {
  const units = await listUnits(space.id);
  const same = units.find((m) => m.source === source.id && m.unit === unit.label);
  const label = same ? same.unit : uniqueLabel(unit.label, units.map((m) => m.unit));
  if (same) await deleteAssets(unitAssets(await loadUnit(space.id, same.unit)));
  const meta: UnitMeta = { space: space.id, unit: label, title: unit.title, source: source.id, order: same?.order ?? Date.now(), fetchedAt: new Date().toISOString() };
  const section: Section = { space: space.id, source: source.id, unit: label, title: unit.title, zyBook: null, chapter: 0, section: 0, subject: null, blocks: unit.blocks };
  await saveSectionUnit(meta, section);
  (same ? res.replaced : res.added).push(label);
}

export async function importFiles(space: Space, files: File[], onProgress: (m: string) => void): Promise<ImportResult> {
  const res: ImportResult = { added: [], replaced: [], failed: [] };
  let source: SourceConfig | null = null;
  for (const file of files) {
    try {
      onProgress(`Reading ${file.name}…`);
      if (/\.json$/i.test(file.name)) {
        await importZyJson(space, file, res);
        continue;
      }
      const unit = await fileToUnit(file, space.id, onProgress);
      source ??= await filesSource(space);
      await store(space, source, unit, res);
    } catch (e) {
      res.failed.push(`${file.name}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return res;
}

export async function importText(space: Space, text: string, label: string): Promise<ImportResult> {
  const res: ImportResult = { added: [], replaced: [], failed: [] };
  await store(space, await filesSource(space), textToUnit(text, label.trim() || 'Pasted notes'), res);
  return res;
}

/** A saved zyBooks section response (.json), as a zyBooks unit. */
async function importZyJson(space: Space, file: File, res: ImportResult): Promise<void> {
  const raw: unknown = JSON.parse(await file.text());
  const zy = space.sources.find((s) => s.kind === 'zybooks');
  const book = (zy?.config as { book?: string } | undefined)?.book || 'imported';
  const probe = normalizeSectionResponse(raw, book);
  const units = await listUnits(space.id);
  const same = units.find((m) => m.zy?.chapter === probe.chapter && m.zy.section === probe.section);
  const meta: UnitMeta = {
    space: space.id,
    unit: same?.unit ?? uniqueLabel(probe.unit, units.map((m) => m.unit)),
    title: probe.title,
    source: zy?.id ?? (await filesSource(space)).id,
    order: probe.chapter * 1000 + probe.section,
    fetchedAt: new Date().toISOString(),
    zy: { book, chapter: probe.chapter, section: probe.section },
  };
  await saveZyUnit(meta, raw);
  (same ? res.replaced : res.added).push(meta.unit);
}
