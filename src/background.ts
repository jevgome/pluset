// Storage first: captures from zyBooks pages go into the vault through it.
import './core/extensionStore';
import { registerHelperLink } from './ai/helperLink';
import { registerAskService } from './ask/service';
import { registerExplainService } from './explain/service';
import { registerBackgroundSync } from './sources/backgroundSync';
import { registerDevReload } from './devReload';

// Clicking the toolbar icon opens the app in a new tab.
chrome.action.onClicked.addListener(() => {
  void chrome.tabs.create({ url: chrome.runtime.getURL('app.html') });
});

// Questions and explanations for the popup on zyBooks pages (src/content/explain.ts).
registerExplainService();

// "Ask about a selection" on zyBooks pages and in the app (src/ask/).
registerAskService();

// The Pluset helper (Claude Code, LibreOffice), which Chrome starts on request (src/ai/helperLink.ts).
registerHelperLink();

// New HuskyCT slides, about every hour while Chrome is open (zyBooks syncs only by hand).
registerBackgroundSync();

// Builds made by scripts/dev-deploy.mjs reload themselves when a newer one is in place.
registerDevReload();
