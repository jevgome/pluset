// The Pluset view in Obsidian: the same main screen as the extension's app (src/app/shell.ts),
// reading Pluset's folder in this vault, with the sources Obsidian can sync (notes in the vault)
// and the AI features (through the helper the plugin starts, or the Claude API).

import { ItemView, type WorkspaceLeaf } from 'obsidian';
import { aiFeature } from '../src/app/aiFeature';
import { gradesFeature } from '../src/app/gradesPanel';
import { mountShell, type Shell } from '../src/app/shell';
import { askText, askYesNo } from './dialogs';
import { obsidianSources } from './sources';
import { DATA_DIR } from './vaultStore';

export const VIEW_TYPE = 'pluset-view';

const UNAVAILABLE = 'Not in Obsidian yet: use the Pluset browser extension for this for now.';

export class PlusetView extends ItemView {
  private shell: Shell | null = null;

  /** `opened` is told when this view opens or closes (the Ask button shows only with Pluset in front). */
  constructor(
    leaf: WorkspaceLeaf,
    private readonly opened: () => void = () => {},
  ) {
    super(leaf);
  }

  override getViewType() {
    return VIEW_TYPE;
  }

  override getDisplayText() {
    return 'Pluset';
  }

  override getIcon() {
    return 'graduation-cap';
  }

  override async onOpen() {
    this.contentEl.empty();
    this.contentEl.addClass('pluset-view');
    this.shell = mountShell(this.contentEl, {
      sources: obsidianSources(this.app, DATA_DIR),
      ai: aiFeature,
      grades: gradesFeature,
      unavailable: UNAVAILABLE,
      prompt: (message, value) => askText(this.app, message, value),
      confirm: (message) => askYesNo(this.app, message),
    });
    window.setTimeout(this.opened);
  }

  override async onClose() {
    this.shell?.dispose();
    this.shell = null;
    window.setTimeout(this.opened);
  }

  /** Pluset's files changed (a sync, or another device). */
  async refresh(): Promise<void> {
    await this.shell?.refresh();
  }

  /** Notes in the vault changed: bring the class's notes up to date. */
  async notesChanged(): Promise<void> {
    await this.shell?.syncQuietly();
  }
}
