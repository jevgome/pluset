// The registry of source kinds. A new kind of content storage = one adapter here.

import { folderAdapter } from './folder';
import { huskyctAdapter } from './huskyct';
import { ONENOTE_IN_OBSIDIAN, onenoteAdapter } from './onenote';
import { customAdapter, filesAdapter } from './simple';
import type { SourceAdapter } from './types';
import { zybooksAdapter } from './zybooks';

export const ADAPTERS: SourceAdapter<never>[] = [
  zybooksAdapter,
  onenoteAdapter(null, ONENOTE_IN_OBSIDIAN), // syncs in Obsidian on Windows, next to the OneNote app
  folderAdapter,
  huskyctAdapter,
  customAdapter, // always offered, for anything not built yet
  filesAdapter,
] as SourceAdapter<never>[];

const UNKNOWN: SourceAdapter = { ...customAdapter, kind: 'unknown', label: 'Unknown source', choosable: false } as SourceAdapter;

export function adapterFor(kind: string): SourceAdapter {
  return (ADAPTERS.find((a) => a.kind === kind) as SourceAdapter | undefined) ?? { ...UNKNOWN, kind };
}

export const choosableAdapters = () => ADAPTERS.filter((a) => a.choosable) as SourceAdapter[];
