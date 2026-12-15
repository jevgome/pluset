// Brings new HuskyCT slides and OneNote pages in on its own, about every hour while Chrome is open
// (service worker side). Only sources that were synced before are checked, and not ones synced
// lately (here, or in Obsidian: the time is in the vault); zyBooks always syncs by hand. The sync
// itself runs in the offscreen document (src/offscreen/sync.ts). When HuskyCT wants the student to
// log in again, the toolbar icon says so, and the next visit to HuskyCT tries again.

import { SETTINGS_KEY } from '../ai/enabled';
import { prefs } from '../core/prefs';
import { listSpaces } from '../core/spaces';
import { ensureOffscreen } from '../offscreen/open';
import type { OffscreenSyncRequest, OffscreenSyncResult } from '../offscreen/sync';
import { BACKGROUND_KINDS, syncedWithin } from './syncLock';

const ALARM = 'pluset:huskyct-sync';
const EVERY_MINUTES = 60;
/** A course synced more recently than this (by hand, or by the last check) is left alone. */
const FRESH_MS = 50 * 60_000;
const LOGIN_KEY = 'huskyct:needsLogin';
const HUSKYCT = /^https:\/\/(lms|huskyct)\.uconn\.edu\//;

let running: Promise<void> | null = null;

/** Syncs the HuskyCT courses due for a check (all of them with `force`). */
export function syncCourses(force = false): Promise<void> {
  running ??= (async () => {
    try {
      const spaces = await listSpaces();
      const due = spaces.flatMap((space) =>
        space.sources
          .filter((s) => BACKGROUND_KINDS.includes(s.kind) && s.lastSync && (force || !syncedWithin(s.lastSync, FRESH_MS)))
          .map((s) => ({ space: space.id, source: s.id })),
      );
      if (!due.length) return;
      await ensureOffscreen();
      const settings = await prefs().get(SETTINGS_KEY);
      let needsLogin = false;
      for (const d of due) {
        const req: OffscreenSyncRequest = { type: 'pluset:offscreen:sync', ...d, settings };
        const res = (await chrome.runtime.sendMessage(req).catch(() => null)) as OffscreenSyncResult | null;
        if (res?.needsLogin) needsLogin = true;
        // A helper that isn't running, or OneNote that isn't open: the next check tries again.
      }
      await showNeedsLogin(needsLogin);
    } catch (e) {
      // No vault or helper yet, and the like: the next check tries again.
      console.warn('Pluset: background HuskyCT sync skipped:', e);
    } finally {
      running = null;
    }
  })();
  return running;
}

async function showNeedsLogin(on: boolean): Promise<void> {
  await chrome.storage.local.set({ [LOGIN_KEY]: on });
  await chrome.action.setBadgeText({ text: on ? '!' : '' });
  if (on) await chrome.action.setBadgeBackgroundColor({ color: '#b45309' });
  await chrome.action.setTitle({ title: on ? 'Pluset: log in to HuskyCT so new slides keep coming in' : 'Pluset' });
}

const needsLogin = async () => !!(await chrome.storage.local.get(LOGIN_KEY))[LOGIN_KEY];

export function registerBackgroundSync(): void {
  // Created once; creating it again on every service worker start would keep pushing it back.
  void chrome.alarms.get(ALARM).then((a) => {
    if (!a) void chrome.alarms.create(ALARM, { delayInMinutes: 2, periodInMinutes: EVERY_MINUTES });
  });
  chrome.alarms.onAlarm.addListener((a) => {
    if (a.name === ALARM) void syncCourses();
  });
  // Waiting on a login: once a HuskyCT page has loaded (the student logged in), try again.
  let lastRetry = 0;
  chrome.tabs.onUpdated.addListener((_tabId, change, tab) => {
    if (change.status !== 'complete' || !HUSKYCT.test(tab.url ?? '') || Date.now() - lastRetry < 60_000) return;
    void needsLogin().then((waiting) => {
      if (!waiting) return;
      lastRetry = Date.now();
      void syncCourses(true);
    });
  });
}
