// Removing classes and sources, with everything that belongs to them.

import { deleteSpaceCheatSheets } from '../ai/cheatSheet';
import { deleteSpaceProblems } from '../ai/store';
import { deleteSpaceSummaries } from '../ai/summary';
import { deleteAssets, deleteSpaceAssets } from '../core/assets';
import { clearProgress } from '../core/progress';
import { removeSpace, updateSpace, type Space } from '../core/spaces';
import { deleteSpaceUnits, deleteUnit, listUnits, loadUnit } from '../core/storage';
import { adapterFor } from '../sources';

export async function deleteClass(space: Space): Promise<void> {
  for (const src of space.sources) await adapterFor(src.kind).forget?.(src.config as never);
  await deleteSpaceUnits(space.id);
  await Promise.all([deleteSpaceAssets(space.id), deleteSpaceProblems(space.id), deleteSpaceSummaries(space.id), deleteSpaceCheatSheets(space.id), clearProgress(space.id)]);
  await removeSpace(space.id);
}

/** Removes a source and its units (with their images). Problems and summaries made from them are kept. */
export async function removeSource(space: Space, sourceId: string): Promise<Space | null> {
  for (const m of (await listUnits(space.id)).filter((u) => u.source === sourceId)) {
    const unit = await loadUnit(space.id, m.unit);
    await deleteAssets((unit?.blocks ?? []).flatMap((b) => ('body' in b ? b.body.images.map((i) => i.url ?? '') : [])));
    await deleteUnit(space.id, m.unit);
  }
  const src = space.sources.find((x) => x.id === sourceId);
  if (src) await adapterFor(src.kind).forget?.(src.config as never);
  return updateSpace(space.id, (s) => ({ ...s, sources: s.sources.filter((x) => x.id !== sourceId) }));
}
