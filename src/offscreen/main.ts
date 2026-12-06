// Offscreen document for the service worker, which can't start workers itself: hosts the
// Python worker ("recreate this level from the page"), reads files linked from course
// pages with pdf.js (Ask about the whole page), and runs the hourly HuskyCT sync.

// Storage first: the HuskyCT sync keeps what it brings in the vault through it.
import '../core/extensionStore';
import { registerOffscreenSync } from './sync';

import type { PageFileLink } from '../ask/messages';
import { matchLevel } from '../engine/client';
import { readPageFiles } from './fileText';
import type { MatchRequest, MatchResult } from '../engine/runtime';

export interface OffscreenMatchRequest {
  type: 'pluset:offscreen:match';
  requests: MatchRequest[];
}

export interface OffscreenFilesRequest {
  type: 'pluset:offscreen:files';
  links: PageFileLink[];
}

chrome.runtime.onMessage.addListener((msg: OffscreenFilesRequest, _sender, sendResponse) => {
  if (msg?.type !== 'pluset:offscreen:files') return false;
  readPageFiles(msg.links).then(sendResponse, () => sendResponse([]));
  return true;
});

chrome.runtime.onMessage.addListener((msg: OffscreenMatchRequest, _sender, sendResponse) => {
  if (msg?.type !== 'pluset:offscreen:match') return false;
  void (async () => {
    const results: MatchResult[] = [];
    for (const r of msg.requests) {
      try {
        results.push(await matchLevel(r));
      } catch (e) {
        results.push({ ok: false, error: e instanceof Error ? e.message : String(e) });
      }
    }
    sendResponse(results);
  })();
  return true;
});

registerOffscreenSync();
