// Drawing PowerPoint slides needs the Pluset helper, which only the browser extension can reach
// for now (the plugin build uses this in place of src/sources/converterAccess.ts). Without it,
// slides are imported as their text and pictures; syncing in the extension later redraws them.

import type { HelperAccess } from '../src/ai/helperLink';

export async function converterAccess(): Promise<HelperAccess | null> {
  return null;
}
