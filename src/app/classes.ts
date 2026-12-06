// Removing classes and sources, with everything that belongs to them. `forget` lets a source's
// adapter drop what it keeps outside the vault (e.g. a folder Chrome let Pluset read).

import { deleteSpaceCheatSheets } from '../ai/cheatSheet';
import { deleteSpaceProblems } from '../ai/store';
import { deleteSpaceSummaries } from '../ai/summary';
import { deleteAssets, deleteSpaceAssets } from '../core/assets';
import { clearProgress } from '../core/progress';
import { removeSpace, updateSpace, type SourceConfig, type Space } from '../core/spaces';
import { deleteSpaceUnits, deleteUnit, listUnits, loadUnit } from '../core/storage';

export type Forget = (src: SourceConfig) => unknown;

export async function deleteClass(space: Space, forget?: Forget): Promise<void> {
  for (const src of space.sources) await forget?.(src);
  await deleteSpaceUnits(space.id);
  await Promise.all([deleteSpaceAssets(space.id), deleteSpaceProblems(space.id), deleteSpaceSummaries(space.id), deleteSpaceCheatSheets(space.id), clearProgress(space.id)]);
  await removeSpace(space.id);
}

/** Removes a source and its units (with their images). Problems and summaries made from them are kept. */
export async function removeSource(space: Space, sourceId: string, forget?: Forget): Promise<Space | null> {
  for (const m of (await listUnits(space.id)).filter((u) => u.source === sourceId)) {
    const unit = await loadUnit(space.id, m.unit);
    await deleteAssets((unit?.blocks ?? []).flatMap((b) => ('body' in b ? b.body.images.map((i) => i.url ?? '') : [])));
    await deleteUnit(space.id, m.unit);
  }
  const src = space.sources.find((x) => x.id === sourceId);
  if (src) await forget?.(src);
  return updateSpace(space.id, (s) => ({ ...s, sources: s.sources.filter((x) => x.id !== sourceId) }));
}
