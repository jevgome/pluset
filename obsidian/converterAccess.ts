// Drawing PowerPoint slides in Obsidian (the plugin build uses this in place of
// src/sources/converterAccess.ts): through the Pluset helper the plugin starts on a computer.
// None on a phone or tablet: slides are imported as their text and pictures there.

import { Platform } from 'obsidian';
import { loadSettings } from '../src/ai/settings';
import { helperAccess, type HelperAccess } from './helperLink';

export async function converterAccess(): Promise<HelperAccess | null> {
  if (!Platform.isDesktopApp) return null;
  const s = await loadSettings();
  return helperAccess({ helperUrl: s.helperUrl, token: s.apiKeys['claude-code'] }).catch(() => null);
}
