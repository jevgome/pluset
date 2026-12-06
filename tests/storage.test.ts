import { beforeEach, describe, expect, it } from 'vitest';
import { deleteCheatSheet, listCheatSheets, saveCheatSheet, type StoredCheatSheet } from '../src/ai/cheatSheet';
import { addAiProblems, deleteAiProblem, listAiProblems, type StoredAiProblem } from '../src/ai/store';
import { loadSummaries, saveSummary, summaryKey, type StoredSummary } from '../src/ai/summary';
import { assetType, deleteAssets, getAsset, putAsset } from '../src/core/assets';
import { memoryStore } from '../src/core/dataStore';
import { indexKey, unitStorageKey } from '../src/core/migrate';
import { clearProgress, loadProgress, recordOutcome } from '../src/core/progress';
import { getSpace, listSpaces, removeSpace, saveSpace, updateSpace, type Space } from '../src/core/spaces';
import { deleteUnit, listUnits, loadUnit, saveSectionUnit, saveZyUnit, uniqueLabel, updateUnitMeta, type UnitMeta } from '../src/core/storage';
import { useDataStore } from '../src/core/store';
import { moveToStore } from '../src/core/vaultMigration';
import type { Section } from '../src/core/model';

let store: ReturnType<typeof memoryStore>;
beforeEach(() => {
  store = memoryStore();
  useDataStore(store);
});

const space = (id: string, name = id): Space => ({ id, name, createdAt: '2026-01-01T00:00:00Z', sources: [] });
const meta = (unit: string, order = 1): UnitMeta => ({ space: 'c1', unit, title: `T ${unit}`, source: 'files', order, fetchedAt: '2026-01-01' });
const section = (title: string) => ({ title, blocks: [] }) as unknown as Section;

describe('classes in the vault', () => {
  it('saves, lists, updates and removes classes', async () => {
    await saveSpace(space('c2', 'Physics'));
    await saveSpace(space('c1', 'Calculus'));
    expect((await listSpaces()).map((s) => s.name)).toEqual(['Calculus', 'Physics']);
    expect(store.files.has('classes/c1/class.json')).toBe(true);
    await updateSpace('c1', (s) => ({ ...s, name: 'Calc II' }));
    expect((await getSpace('c1'))?.name).toBe('Calc II');
    expect(await updateSpace('missing', (s) => s)).toBeNull();
    await removeSpace('c1');
    expect((await listSpaces()).map((s) => s.id)).toEqual(['c2']);
  });

  it('skips class folders without a readable class file', async () => {
    await store.write('classes/half/units/x.json', '{}');
    await store.write('classes/bad/class.json', '{oops');
    await saveSpace(space('c1'));
    expect((await listSpaces()).map((s) => s.id)).toEqual(['c1']);
  });
});

describe('units in the vault', () => {
  it('keeps listing and content apart', async () => {
    await saveSectionUnit(meta('Lecture 2', 2), section('Two'));
    await saveSectionUnit(meta('Lecture 1', 1), section('One'));
    expect((await listUnits('c1')).map((m) => m.unit)).toEqual(['Lecture 1', 'Lecture 2']);
    expect(store.files.has('classes/c1/units/Lecture 1.json')).toBe(true);
    expect(store.files.has('classes/c1/content/Lecture 1.json')).toBe(true);
    expect(await loadUnit('c1', 'Lecture 1')).toMatchObject({ title: 'One', space: 'c1', unit: 'Lecture 1', source: 'files' });

    await updateUnitMeta('c1', 'Lecture 2', { order: 0 });
    expect((await listUnits('c1')).map((m) => m.unit)).toEqual(['Lecture 2', 'Lecture 1']);
    expect((await loadUnit('c1', 'Lecture 2'))?.title).toBe('Two');

    await deleteUnit('c1', 'Lecture 2');
    expect((await listUnits('c1')).map((m) => m.unit)).toEqual(['Lecture 1']);
    expect(await loadUnit('c1', 'Lecture 2')).toBeNull();
  });

  it('keeps zyBooks units raw', async () => {
    await saveZyUnit({ ...meta('8.5'), source: 'zybooks', zy: { book: 'B', chapter: 8, section: 5 } }, { anything: true });
    expect(JSON.parse(new TextDecoder().decode(store.files.get('classes/c1/content/8.5.json')))).toEqual({ format: 'zybooks', raw: { anything: true } });
  });

  it('gives labels that differ only in case different names', () => {
    expect(uniqueLabel('Notes', ['notes'])).toBe('Notes (2)');
    expect(uniqueLabel('notes', ['Notes', 'NOTES (2)'])).toBe('notes (3)');
  });
});

describe('images in the vault', () => {
  it('stores files with an extension and reads them back typed', async () => {
    const url = await putAsset('c1', new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1])], { type: 'image/png' }));
    expect(url).toMatch(/^asset:c1\/[0-9a-f-]+\.png$/);
    const blob = await getAsset(url);
    expect(blob?.type).toBe('image/png');
    expect([...new Uint8Array(await blob!.arrayBuffer())]).toEqual([0x89, 0x50, 0x4e, 0x47, 1]);
    await deleteAssets([url, 'https://example.com/x.png']);
    expect(await getAsset(url)).toBeNull();
  });

  it('works out the type of files saved without an extension', () => {
    expect(assetType('abc', new Uint8Array([0xff, 0xd8, 0xff, 0]))).toBe('image/jpeg');
    expect(assetType('abc', new TextEncoder().encode('{"lines":[]}'))).toBe('application/json');
    expect(assetType('abc', new TextEncoder().encode('<svg xmlns="x"/>'))).toBe('image/svg+xml');
    expect(assetType('abc.webp', new Uint8Array())).toBe('image/webp');
  });
});

describe('progress, problems, summaries and cheat sheets in the vault', () => {
  it('records practice', async () => {
    const o = { attempted: true, firstTryCorrect: true, solved: true, viewedSolution: false };
    await Promise.all([recordOutcome('c1', 'a', o), recordOutcome('c1', 'a', o), recordOutcome('c1', 'b', o)]);
    expect((await loadProgress('c1')).a?.attempts).toBe(2);
    await clearProgress('c1');
    expect(await loadProgress('c1')).toEqual({});
  });

  it('keeps generated problems per unit', async () => {
    const p = (id: string, s: string) => ({ id, space: 'c1', section: s }) as StoredAiProblem;
    await addAiProblems('c1', [p('1', '8.5'), p('2', '8.6'), p('3', '8.5')]);
    expect((await listAiProblems('c1', ['8.5'])).map((x) => x.id)).toEqual(['1', '3']);
    expect((await listAiProblems('c1')).map((x) => x.id).sort()).toEqual(['1', '2', '3']);
    await deleteAiProblem('c1', '8.6', '2');
    expect(store.files.has('classes/c1/problems/8.6.json')).toBe(false);
  });

  it('keeps every detail level of a summary in its unit’s file', async () => {
    const s = (section: string, detail: number) => ({ space: 'c1', detail, summary: { section } }) as StoredSummary;
    await saveSummary(s('8.5', 5));
    await saveSummary(s('8.5', 2));
    await saveSummary(s('8.6', 5));
    expect(Object.keys(await loadSummaries('c1')).sort()).toEqual(['8.5', summaryKey('8.5', 2), '8.6'].sort());
    expect(store.files.has('classes/c1/summaries/8.5.json')).toBe(true);
  });

  it('keeps one file per cheat sheet', async () => {
    const sheet = (id: string, createdAt: string) => ({ id, space: 'c1', createdAt }) as StoredCheatSheet;
    await saveCheatSheet(sheet('a', '2026-01-01'));
    await saveCheatSheet(sheet('b', '2026-02-01'));
    expect((await listCheatSheets('c1')).map((s) => s.id)).toEqual(['b', 'a']);
    await deleteCheatSheet({ space: 'c1', id: 'b' });
    expect((await listCheatSheets('c1')).map((s) => s.id)).toEqual(['a']);
  });
});

describe('moving the browser’s data into the vault', () => {
  it('copies every class with its units, images and generated material', async () => {
    const m = { ...meta('8.5'), space: 'c1' };
    const data = {
      spaces: [space('c1', 'Calculus')],
      [indexKey('c1')]: [m],
      [unitStorageKey('c1', '8.5')]: { meta: m, format: 'section', section: section('Derivatives') },
      'progress:c1': { k: { attempts: 1, firstTryCorrect: 1, solved: 1, solutionsViewed: 0, lastSeen: 1 } },
      'ai:problems:c1': { '8.5': [{ id: 'p1', space: 'c1', section: '8.5' }] },
      'ai:summaries:c1': { '8.5': { space: 'c1', summary: { section: '8.5' } }, '8.5@2': { space: 'c1', detail: 2, summary: { section: '8.5' } } },
      cheatsheets: [{ id: 's1', space: 'c1', createdAt: '2026-01-01' }, { id: 's2', space: 'other', createdAt: '2026-01-01' }],
      'space:current': 'c1',
    };
    async function* assets(id: string): AsyncIterable<[string, Uint8Array]> {
      if (id === 'c1') yield ['0000-uuid', new Uint8Array([0x89, 0x50, 0x4e, 0x47])];
    }
    const steps: string[] = [];
    await moveToStore(data, assets, store, (p) => steps.push(p.what));

    expect((await listSpaces()).map((s) => s.name)).toEqual(['Calculus']);
    expect((await loadUnit('c1', '8.5'))?.title).toBe('Derivatives');
    expect((await getAsset('asset:c1/0000-uuid'))?.type).toBe('image/png');
    expect((await loadProgress('c1')).k?.attempts).toBe(1);
    expect((await listAiProblems('c1')).map((p) => p.id)).toEqual(['p1']);
    expect(Object.keys(await loadSummaries('c1')).sort()).toEqual(['8.5', '8.5@2']);
    expect((await listCheatSheets('c1')).map((s) => s.id)).toEqual(['s1']);
    expect(steps.at(-1)).toBe('Done');
    // The class file is written last, so a move cut short leaves no half class showing.
    expect([...store.files.keys()].at(-1)).toBe('classes/c1/class.json');
  });
});
