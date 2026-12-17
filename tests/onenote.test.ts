import { beforeEach, describe, expect, it, vi } from 'vitest';
import { memoryStore } from '../src/core/dataStore';
import type { Space } from '../src/core/spaces';
import { listUnits, loadUnit } from '../src/core/storage';
import { useDataStore } from '../src/core/store';
import { findSection, itemPaths, onenoteAdapter, pageLabel, pageVersion, sectionPages, type OneNoteBridge, type OneNoteItem } from '../src/sources/onenote';

vi.mock('obsidian', () => ({ Platform: { isDesktopApp: false, isWin: false } }));
// Drawing PDF pages needs a canvas: a page's "PDF" here is its text, made into one block.
vi.mock('../src/sources/fileUnits', () => ({
  pdfVersion: (base: string) => `${base}|pages3`,
  fileToUnit: async (file: File) => ({ label: 'page', title: 'page', assets: [], blocks: [{ kind: 'text', id: 1, caption: '', activityType: null, body: { html: await file.text(), images: [] } }] }),
}));

const { encodedScript, explain, psString } = await import('../obsidian/onenoteBridge');

const NB = { kind: 'notebook', id: 'nb', name: 'Jeth @ UConn', parent: null, modified: '' } as const;
const items = (): OneNoteItem[] => [
  NB,
  { kind: 'section', id: 's-quick', name: 'Quick Notes', parent: 'nb', modified: '' },
  { kind: 'group', id: 'g-math', name: 'Math', parent: 'nb', modified: '' },
  { kind: 'section', id: 's-me', name: 'ME 2232', parent: 'g-math', modified: '' },
  { kind: 'page', id: 'p1', name: '1.2', parent: 's-me', modified: '2026-01-22T16:59:11Z', level: '1' },
  { kind: 'page', id: 'p2', name: 'Tutorial', parent: 's-me', modified: '2026-01-23T10:00:00Z', level: '2' },
  { kind: 'page', id: 'p3', name: '.', parent: 's-me', modified: '2026-01-24T10:00:00Z', level: '1' },
  { kind: 'page', id: 'q1', name: 'Clubs', parent: 's-quick', modified: '2026-01-01T00:00:00Z', level: '1' },
];

describe('reading the notebook list', () => {
  it('knows each item’s path', () => {
    const paths = itemPaths(items());
    expect(paths.get('s-me')).toEqual(['Jeth @ UConn', 'Math', 'ME 2232']);
    expect(paths.get('p1')).toEqual(['Jeth @ UConn', 'Math', 'ME 2232', '1.2']);
  });

  it('finds a chosen section by ID, or by its path when the ID changed', () => {
    const list = items();
    expect(findSection(list, { id: 's-me', path: [] })?.id).toBe('s-me');
    expect(findSection(list, { id: 'old-id', path: ['Jeth @ UConn', 'Math', 'ME 2232'] })?.id).toBe('s-me');
    expect(findSection(list, { id: 'old-id', path: ['Jeth @ UConn', 'ME 2232'] })).toBeNull();
  });

  it('lists a section’s pages in order, with labels for untitled ones', () => {
    expect(sectionPages(items(), 's-me').map(pageLabel)).toEqual(['1.2', 'Tutorial', 'Untitled page']);
  });

  it('versions a page by when it changed and its title', () => {
    const p = items()[4]!;
    expect(pageVersion(p)).not.toBe(pageVersion({ ...p, modified: '2026-02-01T00:00:00Z' }));
    expect(pageVersion(p)).not.toBe(pageVersion({ ...p, name: '1.2 Vectors' }));
    expect(pageVersion(p)).toBe(pageVersion({ ...p }));
  });
});

describe('the PowerShell bridge', () => {
  it('quotes strings for PowerShell, curly quotes too', () => {
    expect(psString("it's")).toBe("'it''s'");
    expect(psString('C:\\Users\\a’b')).toBe("'C:\\Users\\a’’b'");
  });

  it('puts the inputs in front of the script, encoded as UTF-16LE', () => {
    const text = Buffer.from(encodedScript('export', ['{A}{1}{B0}', "x'y"], 'C:\\Temp\\é'), 'base64').toString('utf16le');
    expect(text.startsWith("$Command = 'export'\n$Ids = @('{A}{1}{B0}', 'x''y')\n$OutDir = 'C:\\Temp\\é'\n")).toBe(true);
    expect(text).toContain('Publish($id, $out, 3');
  });

  it('explains OneNote’s errors', () => {
    expect(explain({ error: 'no_onenote' })).toMatch(/OneNote desktop app/);
    expect(explain({ error: 'failed', message: 'Exception from HRESULT: 0x80042014' })).toMatch(/isn’t in OneNote any more/);
  });
});

describe('syncing sections', () => {
  beforeEach(() => useDataStore(memoryStore()));

  const space: Space = { id: 'c1', name: 'ME', createdAt: '', sources: [] };
  const fakeBridge = (list: () => OneNoteItem[]): OneNoteBridge & { exported: string[] } => {
    const exported: string[] = [];
    return {
      exported,
      list: async () => list(),
      exportPage: async (id) => {
        exported.push(id);
        return new TextEncoder().encode(`<p>ink of ${id}</p>`);
      },
    };
  };
  const sync = (bridge: OneNoteBridge, sections = [{ id: 's-me', path: ['Jeth @ UConn', 'Math', 'ME 2232'] }]) =>
    onenoteAdapter(bridge, 'elsewhere').sync!({ space, source: { id: 'src1', kind: 'onenote', config: { sections } } as never, onProgress: () => {}, signal: new AbortController().signal });

  it('asks for a section first', async () => {
    const res = await sync(fakeBridge(items), []);
    expect(res.needsSetup).toBe(true);
  });

  it('adds the pages, then only redoes changed ones and drops deleted ones', async () => {
    let list = items();
    const bridge = fakeBridge(() => list);
    let res = await sync(bridge);
    expect([res.added, res.updated, res.removed]).toEqual([3, 0, 0]);
    const units = await listUnits('c1');
    expect(units.map((u) => [u.unit, u.title])).toEqual([
      ['1.2', '1.2'],
      ['Tutorial', 'Tutorial'],
      ['Untitled page', 'Untitled page'],
    ]);
    expect((await loadUnit('c1', '1.2'))?.blocks[0]).toMatchObject({ body: { html: '<p>ink of p1</p>' } });

    list = items().filter((i) => i.id !== 'p3').map((i) => (i.id === 'p1' ? { ...i, modified: '2026-03-01T00:00:00Z' } : i));
    bridge.exported.length = 0;
    res = await sync(bridge);
    expect([res.added, res.updated, res.removed, res.unchanged]).toEqual([0, 1, 1, 1]);
    expect(bridge.exported).toEqual(['p1']);
  });

  it('files each page under its section in the library, subpages nested, in OneNote’s order', async () => {
    const bridge = fakeBridge(items);
    // One section: the section's name, not the notebook's.
    await sync(bridge);
    expect((await listUnits('c1')).map((u) => [u.unit, u.folder, u.depth])).toEqual([
      ['1.2', ['ME 2232'], 0],
      ['Tutorial', ['ME 2232'], 1],
      ['Untitled page', ['ME 2232'], 0],
    ]);
    // Two sections in one notebook: each its path below the notebook, in the order chosen.
    await sync(bridge, [
      { id: 's-me', path: ['Jeth @ UConn', 'Math', 'ME 2232'] },
      { id: 's-quick', path: ['Jeth @ UConn', 'Quick Notes'] },
    ]);
    expect((await listUnits('c1')).map((u) => [u.unit, u.folder])).toEqual([
      ['1.2', ['Math', 'ME 2232']],
      ['Tutorial', ['Math', 'ME 2232']],
      ['Untitled page', ['Math', 'ME 2232']],
      ['Clubs', ['Quick Notes']],
    ]);
  });

  it('keeps the pages when the section can’t be found', async () => {
    let list = items();
    const bridge = fakeBridge(() => list);
    await sync(bridge);
    list = [NB];
    const res = await sync(bridge);
    expect(res.removed).toBe(0);
    expect(res.failed[0]).toMatch(/not found in OneNote/);
    expect((await listUnits('c1')).length).toBe(3);
  });

  it('syncs elsewhere without a bridge', () => {
    const a = onenoteAdapter(null, 'Sync it in Obsidian on Windows.');
    expect(a.syncsElsewhere).toBe('Sync it in Obsidian on Windows.');
    expect(a.sync).toBeUndefined();
  });
});
