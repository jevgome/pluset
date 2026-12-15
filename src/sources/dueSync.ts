// The hourly sync where Pluset's page itself runs it (Obsidian): every class's HuskyCT courses
// and OneNote sections that were synced before and not lately, here or in the browser extension
// (the time is in the vault, so the two apps take turns rather than both syncing).

import { getSpace, listSpaces } from '../core/spaces';
import { BACKGROUND_KINDS, markSynced, syncedWithin, withSourceLock } from './syncLock';
import type { SourceAdapter } from './types';

export interface DueSyncResult {
  changed: number;
  /** Labels of sources whose site wants the student to log in again. */
  needsLogin: string[];
}

export async function syncDue(adapterFor: (kind: string) => SourceAdapter, freshMs: number): Promise<DueSyncResult> {
  const out: DueSyncResult = { changed: 0, needsLogin: [] };
  for (const space of await listSpaces()) {
    for (const s of space.sources) {
      const adapter = adapterFor(s.kind);
      if (!BACKGROUND_KINDS.includes(s.kind) || !s.lastSync || adapter.syncsElsewhere || !adapter.sync) continue;
      // Read again just before: the other app may have synced it meanwhile.
      const now = (await getSpace(space.id))?.sources.find((x) => x.id === s.id);
      if (!now || syncedWithin(now.lastSync, freshMs)) continue;
      try {
        const locked = await withSourceLock(s.id, () => adapter.sync!({ space, source: now as never, onProgress: () => {}, signal: new AbortController().signal }));
        if (!locked.ran) continue; // syncing by hand right now
        const res = locked.value;
        if (res.needsLogin) {
          out.needsLogin.push(`${adapter.label} (${space.name})`);
          continue;
        }
        const changed = res.added + res.updated + (res.removed ?? 0);
        out.changed += changed;
        if (changed || res.unchanged) await markSynced(space.id, s.id);
      } catch (e) {
        // OneNote or the network not there right now: the next check tries again.
        console.warn(`Pluset: background sync of ${adapter.label} skipped:`, e);
      }
    }
  }
  return out;
}
