// The kinds of sources in Obsidian. Notes in the vault, OneNote on Windows and, on a computer,
// HuskyCT and zyBooks (each with a login of Pluset's own: huskyctSession.ts, zybooksSession.ts)
// sync here. On a phone or tablet those two need the browser's login: they sync in the Pluset
// browser extension, and what they bring in shows up here.

import { Platform, type App } from 'obsidian';
import { openAddFiles } from '../src/app/addFilesPanel';
import { removeSource } from '../src/app/classes';
import { sourceWizards } from '../src/app/classWizard';
import { h } from '../src/app/dom';
import type { SourcesFeature } from '../src/app/shell';
import { useHuskyAccess } from '../src/huskyct/api';
import { huskyctAdapter, useHuskySignIn } from '../src/sources/huskyct';
import { ONENOTE_ELSEWHERE, onenoteAdapter } from '../src/sources/onenote';
import { customAdapter, filesAdapter } from '../src/sources/simple';
import type { SourceAdapter } from '../src/sources/types';
import { huskySignIn, huskySignInQuietly, obsidianHuskyAccess } from './huskyctSession';
import { obsidianZyFetch, obsidianZyLogin } from './zybooksSession';
import { useZyFetch } from '../src/zybooks/api';
import { useZyLogin, zybooksAdapter } from '../src/sources/zybooks';
import { onenoteBridge } from './onenoteBridge';
import { vaultFolderAdapter } from './vaultFolder';

type Config = Record<string, string | undefined>;

/** A source that syncs in the browser extension. */
function inExtension(kind: string, label: string, login: string, description: string, defaults: () => Config, summary: (c: Config) => string): SourceAdapter<Config> {
  return {
    kind,
    label,
    description: `${description} Syncs in the Pluset browser extension.`,
    status: 'auto',
    choosable: true,
    syncsElsewhere: `Sync ${label} in the Pluset browser extension (it has your ${login} login). What it brings in shows up here.`,
    defaults,
    summary,
    form: () =>
      h(
        'p',
        { class: 'hint' },
        `${label} syncs in the Pluset browser extension, which has your ${login} login. Set it up there, in this source’s Settings; what it brings in shows up here.`,
      ),
  };
}

const zybooksElsewhere = inExtension(
  'zybooks',
  'zyBooks',
  'zyBooks',
  'An interactive zyBooks textbook.',
  () => ({ book: '' }),
  (c) => (c.book ? `${c.book} · whole book` : 'no book code yet'),
);

const huskyctElsewhere = inExtension(
  'huskyct',
  'HuskyCT',
  'HuskyCT',
  'Lecture slides and other files posted in a HuskyCT course.',
  () => ({ courseUrl: '', host: '', courseId: '', courseName: '' }),
  (c) => c.courseName || c.courseId || (c.courseUrl ? 'check the course link in the extension' : 'no course chosen yet'),
);

export function obsidianSources(app: App, dataDir: string): SourcesFeature {
  const onenote = onenoteAdapter(onenoteBridge(), ONENOTE_ELSEWHERE);
  let huskyct = huskyctElsewhere as unknown as SourceAdapter;
  let zybooks = zybooksElsewhere as unknown as SourceAdapter;
  if (Platform.isDesktopApp) {
    useHuskyAccess(obsidianHuskyAccess);
    useHuskySignIn(huskySignIn, huskySignInQuietly);
    huskyct = huskyctAdapter as unknown as SourceAdapter;
    // zyBooks with a login of Pluset's own, as HuskyCT.
    useZyFetch(obsidianZyFetch);
    useZyLogin(obsidianZyLogin);
    zybooks = zybooksAdapter as unknown as SourceAdapter;
  }
  const adapters = [zybooks, onenote, vaultFolderAdapter(app, dataDir), huskyct, customAdapter, filesAdapter] as SourceAdapter[];
  const unknown = { ...customAdapter, kind: 'unknown', label: 'Unknown source', choosable: false } as SourceAdapter;
  const adapterFor = (kind: string) => adapters.find((a) => a.kind === kind) ?? { ...unknown, kind };
  return {
    adapterFor,
    ...sourceWizards(() => adapters.filter((a) => a.choosable)),
    openAddFiles,
    removeSource: (space, id) => removeSource(space, id, (src) => adapterFor(src.kind).forget?.(src.config as never)),
  };
}
