// "Ask" on HuskyCT pages: the same overlay as on zyBooks pages (src/ask/overlay.ts), without
// zyBooks' answer buttons. Built separately as one classic script (vite.content.config.ts).
//
// On any other site, the service worker injects it when the Ask shortcut is pressed (see
// src/ask/service.ts), after setting `plusetAskOptions`: there it has no button, and asks about
// the page's text and a screenshot, not attached files.

import { startAsk, type ChromeAskOptions as AskOptions } from '../ask/chromeBackend';

const w = window as unknown as { plusetAsk?: boolean; plusetAskOptions?: AskOptions };
if (window === window.top && !w.plusetAsk) {
  w.plusetAsk = true;
  startAsk(w.plusetAskOptions ?? {});
}
