// "Ask" on HuskyCT pages: the same overlay as on zyBooks pages (src/ask/overlay.ts), without
// zyBooks' answer buttons. Built separately as one classic script (vite.content.config.ts).

import { startAsk } from '../ask/overlay';

if (window === window.top && !(window as unknown as { plusetAsk?: boolean }).plusetAsk) {
  (window as unknown as { plusetAsk?: boolean }).plusetAsk = true;
  startAsk();
}
