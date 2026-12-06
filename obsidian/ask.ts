// "Ask about a selection" in Obsidian: the same window as in the extension (src/ask/overlay.ts),
// asking the AI from here (through the helper the plugin starts, or the Claude API). On a
// computer the screenshot comes from Obsidian's own window (Electron); on a phone there is none,
// and Ask uses the text on the screen.

import { Platform, type App } from 'obsidian';
import { askQuestion } from '../src/ask/answer';
import type { CaptureResponse } from '../src/ask/messages';
import type { AskBackend } from '../src/ask/overlay';

declare const require: (id: string) => unknown;

/** The longest side of the screenshot sent to the model, in pixels (as in the extension). */
const MAX_SIDE = 1600;

interface NativeImage {
  getSize(): { width: number; height: number };
  resize(o: { width?: number; height?: number }): NativeImage;
  toDataURL(): string;
  isEmpty(): boolean;
}
interface Electron {
  remote?: { getCurrentWebContents(): { capturePage(rect: { x: number; y: number; width: number; height: number }): Promise<NativeImage> } };
  webFrame?: { getZoomFactor(): number };
}

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Part of Obsidian's window as a PNG. */
async function capture(box: { left: number; top: number; width: number; height: number }): Promise<CaptureResponse> {
  if (!Platform.isDesktopApp) return { ok: false, error: 'screenshots aren’t available on a phone or tablet' };
  try {
    const electron = require('electron') as Electron;
    const remote = electron.remote ?? (require('@electron/remote') as Electron['remote']);
    if (!remote) return { ok: false, error: 'Obsidian doesn’t allow screenshots here' };
    // The box is in CSS pixels; Obsidian's zoom (Ctrl +/−) scales them.
    const zoom = electron.webFrame?.getZoomFactor() ?? 1;
    let image = await remote.getCurrentWebContents().capturePage({
      x: Math.round(box.left * zoom),
      y: Math.round(box.top * zoom),
      width: Math.max(1, Math.round(box.width * zoom)),
      height: Math.max(1, Math.round(box.height * zoom)),
    });
    if (image.isEmpty()) return { ok: false, error: 'the screenshot came back empty' };
    const { width, height } = image.getSize();
    if (Math.max(width, height) > MAX_SIDE) image = width >= height ? image.resize({ width: MAX_SIDE }) : image.resize({ height: MAX_SIDE });
    return { ok: true, image: image.toDataURL() };
  } catch (e) {
    return { ok: false, error: errorText(e) };
  }
}

export function obsidianAskBackend(app: App): AskBackend {
  return {
    // Obsidian's hotkeys are set in its settings; the button shows none.
    shortcut: async () => '',
    capture: (req) => capture(req.box),
    ask(q, onText) {
      const controller = new AbortController();
      let soFar = '';
      const done = askQuestion(q, (piece) => onText((soFar += piece)), controller.signal, async () =>
        Platform.isDesktopApp ? 'The screenshot didn’t work' : 'There are no screenshots on a phone or tablet',
      );
      return { done, cancel: () => controller.abort() };
    },
    page() {
      // The open note's name, or for Pluset the item open in it.
      const view = app.workspace.getMostRecentLeaf()?.view;
      const name = view?.getDisplayText() ?? 'Obsidian';
      const item = view?.containerEl.querySelector('.topbar__title')?.textContent?.trim();
      return { title: item ? `${item} (${name})` : name, url: '' };
    },
  };
}
