// One sync of a source at a time, wherever it starts: Pluset's page, another tab, or the hourly
// background sync. A browser lock (Web Locks) is shared by every page of the extension, so a
// second sync of the same source waits for nothing: it's skipped.

import { updateSpace } from '../core/spaces';

export type Locked<T> = { ran: true; value: T } | { ran: false };

/** Runs `fn` unless this source is syncing elsewhere right now. */
export async function withSourceLock<T>(sourceId: string, fn: () => Promise<T>): Promise<Locked<T>> {
  const locks = (globalThis.navigator as Navigator | undefined)?.locks;
  if (!locks) return { ran: true, value: await fn() };
  return locks.request(`pluset:sync:${sourceId}`, { ifAvailable: true }, async (lock): Promise<Locked<T>> => (lock ? { ran: true, value: await fn() } : { ran: false }));
}

/** Records that a source was synced now. */
export async function markSynced(spaceId: string, sourceId: string): Promise<void> {
  await updateSpace(spaceId, (x) => ({ ...x, sources: x.sources.map((y) => (y.id === sourceId ? { ...y, lastSync: new Date().toISOString() } : y)) }));
}
