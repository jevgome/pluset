// The hourly sync of HuskyCT courses and OneNote sections, run in the offscreen document for the
// service worker (which can't draw PDF pages: no canvas). The offscreen document has no chrome.storage, so the service worker
// sends the AI settings along (they say how to reach the helper, which keeps the vault's files).

import { SETTINGS_KEY } from '../ai/enabled';
import { memoryPrefs, usePrefs } from '../core/prefs';
import { getSpace } from '../core/spaces';
import { adapterFor } from '../sources';
import { BACKGROUND_KINDS, markSynced, withSourceLock } from '../sources/syncLock';

export interface OffscreenSyncRequest {
  type: 'pluset:offscreen:sync';
  space: string;
  source: string;
  settings: unknown;
}

export interface OffscreenSyncResult {
  ok: boolean;
  /** Items added, updated or removed. */
  changed?: number;
  needsLogin?: boolean;
  error?: string;
}

/** Sent to every extension page once a background sync changed a class, so an open Pluset page shows it. */
export interface SyncedNotice {
  type: 'pluset:synced';
  space: string;
}

async function run(msg: OffscreenSyncRequest): Promise<OffscreenSyncResult> {
  const prefs = memoryPrefs();
  await prefs.set(SETTINGS_KEY, msg.settings);
  usePrefs(prefs);
  const space = await getSpace(msg.space);
  const source = space?.sources.find((s) => s.id === msg.source);
  const adapter = source && adapterFor(source.kind);
  if (!space || !source || !adapter?.sync || !BACKGROUND_KINDS.includes(source.kind)) return { ok: false, error: 'not found' };
  const locked = await withSourceLock(source.id, () =>
    adapter.sync!({ space, source: source as never, onProgress: () => {}, signal: new AbortController().signal }),
  );
  if (!locked.ran) return { ok: true, changed: 0 }; // syncing in Pluset's page right now
  const res = locked.value;
  if (res.needsLogin) return { ok: false, needsLogin: true, error: res.message };
  const changed = res.added + res.updated + (res.removed ?? 0);
  if (changed || res.unchanged) await markSynced(space.id, source.id);
  if (changed) void chrome.runtime.sendMessage({ type: 'pluset:synced', space: space.id } satisfies SyncedNotice).catch(() => {});
  return { ok: true, changed };
}

export function registerOffscreenSync(): void {
  chrome.runtime.onMessage.addListener((msg: OffscreenSyncRequest, _sender, sendResponse) => {
    if (msg?.type !== 'pluset:offscreen:sync') return false;
    run(msg).then(sendResponse, (e: unknown) => sendResponse({ ok: false, error: e instanceof Error ? e.message : String(e) } satisfies OffscreenSyncResult));
    return true;
  });
}
