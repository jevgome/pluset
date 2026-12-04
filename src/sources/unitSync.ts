// Shared by sources that re-read a set of files on every sync (markdown folder,
// HuskyCT): each item has a stable key and a version fingerprint. New items are added,
// changed ones rebuilt (their old pictures removed), unchanged ones kept (moved if their
// position changed), and items that are gone removed, but only after a complete read.

import { deleteAssets } from '../core/assets';
import type { Section } from '../core/model';
import { deleteUnit, listUnits, loadUnit, saveSectionUnit, uniqueLabel, updateUnitMeta, type UnitMeta } from '../core/storage';
import type { FileUnit } from './fileUnits';
import type { SyncResult } from './types';

export interface SyncItem {
  key: string;
  /**
   * Reads enough to know the item's version (cheap), and how to build it (costly, only
   * when it changed). null skips the item (e.g. an empty note). Throwing records a failure
   * and keeps what was there before.
   */
  prepare(): Promise<{
    version: string;
    label: string;
    build(): Promise<FileUnit>;
    /** Whether an import with this other version is still good enough to keep. */
    keep?(oldVersion: string): boolean;
    /** The version to store, once built (default: `version`). */
    settle?(unit: FileUnit): string;
  } | null>;
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
export const unitAssets = (s: Section | null) => (s?.blocks ?? []).flatMap((b) => ('body' in b ? b.body.images.map((i) => i.url ?? '') : []));

export async function syncUnits(opts: {
  space: string;
  sourceId: string;
  items: SyncItem[];
  /** Whether the list of items is complete (only then are missing ones removed). */
  complete: () => boolean;
  /** Why a removed item is gone, e.g. "no longer in the folder". */
  goneReason: string;
  /** How to name an item in the log (default: its key; undefined: the item's label). */
  name?: (key: string) => string | undefined;
  onProgress: (m: string) => void;
  signal: AbortSignal;
  res: SyncResult;
}): Promise<SyncResult> {
  const { space, sourceId, items, onProgress, signal, res } = opts;
  const name = (k: string, label?: string) => (opts.name ? (opts.name(k) ?? label ?? k) : k);
  res.removed ??= 0;
  res.unchanged ??= 0;
  const all = await listUnits(space);
  const mine = all.filter((m) => m.source === sourceId);
  const byKey = new Map(mine.filter((m) => m.origin).map((m) => [m.origin!.key, m]));
  const labels = new Set(all.map((m) => m.unit));
  const seen = new Set<string>();

  for (const [order, item] of items.entries()) {
    if (signal.aborted) break;
    const old = byKey.get(item.key);
    try {
      const prepared = await item.prepare();
      if (!prepared) continue;
      seen.add(item.key);
      if (old && (old.origin!.version === prepared.version || prepared.keep?.(old.origin!.version))) {
        res.unchanged!++;
        if (old.order !== order) await updateUnitMeta(space, old.unit, { order });
        continue;
      }
      const unit = await prepared.build();
      const label = old?.unit ?? uniqueLabel(prepared.label, labels);
      labels.add(label);
      if (old) await deleteAssets(unitAssets(await loadUnit(space, old.unit)));
      const meta: UnitMeta = { space, unit: label, title: unit.title, source: sourceId, order, fetchedAt: new Date().toISOString(), origin: { key: item.key, version: prepared.settle?.(unit) ?? prepared.version } };
      const section: Section = { space, source: sourceId, unit: label, title: unit.title, zyBook: null, chapter: 0, section: 0, subject: null, blocks: unit.blocks };
      await saveSectionUnit(meta, section);
      if (old) res.updated++;
      else res.added++;
      onProgress(`${old ? '↻' : '✓'} ${name(item.key)}`);
    } catch (e) {
      res.failed.push(`${name(item.key)}: ${message(e)}`);
      if (old) seen.add(item.key); // keep what was there before
    }
  }

  if (!signal.aborted && opts.complete()) {
    for (const m of mine) {
      if (m.origin && seen.has(m.origin.key)) continue;
      await deleteAssets(unitAssets(await loadUnit(space, m.unit)));
      await deleteUnit(space, m.unit);
      res.removed!++;
      onProgress(`− ${m.origin ? name(m.origin.key, m.unit) : m.unit} (${opts.goneReason})`);
    }
  }
  return res;
}
