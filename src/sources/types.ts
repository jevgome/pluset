// A source adapter knows how one kind of content storage (zyBooks, OneNote, a
// markdown folder, HuskyCT, ...) is set up and brought into a class. Adding a new
// kind = one adapter file registered in src/sources/index.ts.

import type { SourceConfig, Space } from '../core/spaces';

export interface SyncContext<C> {
  space: Space;
  source: SourceConfig<C>;
  onProgress: (message: string) => void;
  signal: AbortSignal;
}

export interface SyncResult {
  added: number;
  updated: number;
  failed: string[];
  /** Units dropped because their file is gone. */
  removed?: number;
  /** Units already up to date. */
  unchanged?: number;
  /** Shown to the student after syncing (e.g. why nothing was synced). */
  message?: string;
  /** The source's settings are missing something it needs: Pluset opens them for the student. */
  needsSetup?: boolean;
  /** The site needs the student to log in again (the background sync shows a badge for it). */
  needsLogin?: boolean;
}

export interface SourceAdapter<C = Record<string, unknown>> {
  kind: string;
  /** Name in the "How are this class's notes stored?" choices, e.g. "OneNote". */
  label: string;
  /** One line under the name. */
  description: string;
  /**
   * 'auto': Sync fetches the content. 'planned': automatic sync isn't built yet (its
   * settings are saved; use Add files meanwhile). 'manual': content comes from Add files.
   */
  status: 'auto' | 'planned' | 'manual';
  /**
   * Set where this source can't sync (zyBooks and HuskyCT need the browser's logins, so they
   * can't sync in Obsidian): why, shown on its disabled Sync button.
   */
  syncsElsewhere?: string;
  /** Offered when creating a class / adding a source (the internal "files" source isn't). */
  choosable: boolean;
  defaults(): C;
  /** Setup form; calls onChange with the new config on every edit. */
  form(config: C, onChange: (config: C) => void): HTMLElement;
  /** One line describing a configured source, e.g. "UCONNME2250 · whole book". */
  summary(config: C): string;
  sync?(ctx: SyncContext<C>): Promise<SyncResult>;
  /** Whether sync can run now without asking the student anything (then Pluset syncs on its own when the class is opened or the tab comes back). */
  canSyncQuietly?(config: C): Promise<boolean>;
  /** Cleans up what the source keeps outside its settings, when it's removed. */
  forget?(config: C): Promise<void>;
}
