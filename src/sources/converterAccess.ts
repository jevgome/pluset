// Where the Pluset helper is, for drawing PowerPoint slides (slideRender.ts). The Obsidian
// plugin's build swaps in obsidian/converterAccess.ts.

import { helperAccess, type HelperAccess } from '../ai/helperLink';
import { loadSettings } from '../ai/settings';

export async function converterAccess(): Promise<HelperAccess | null> {
  const s = await loadSettings();
  return helperAccess({ helperUrl: s.helperUrl, token: s.apiKeys['claude-code'] });
}
