import { describe, expect, it } from 'vitest';
import { migratedSpaceId, planMigration, SCHEMA_KEY, SCHEMA_VERSION } from '../src/core/migrate';
import { indexKey, unitStorageKey } from '../src/core/migrate';
import { uniqueLabel } from '../src/core/storage';
import { pptxParagraphs } from '../src/sources/fileUnits';
import { markdownTitle, markdownToHtml } from '../src/sources/markdown';

describe('migration to classes', () => {
  const old = {
    'library:index': [
      { book: 'ME2250', chapter: 8, section: 5, title: 'Minor losses', fetchedAt: 't1' },
      { book: 'ME2250', chapter: 8, section: 4, title: 'Major losses', fetchedAt: 't2' },
      { book: 'CHEM', chapter: 1, section: 1, title: 'Atoms', fetchedAt: 't3' },
    ],
    'library:section:ME2250:8.5': { book: 'ME2250', chapter: 8, section: 5, title: 'Minor losses', fetchedAt: 't1', raw: { r: 85 } },
    'library:section:ME2250:8.4': { book: 'ME2250', chapter: 8, section: 4, title: 'Major losses', fetchedAt: 't2', raw: { r: 84 } },
    'library:section:CHEM:1.1': { book: 'CHEM', chapter: 1, section: 1, title: 'Atoms', fetchedAt: 't3', raw: { r: 11 } },
    'ai:problems:ME2250': { '8.5': [{ id: 'p1', book: 'ME2250', section: '8.5' }] },
    'ai:summaries:ME2250': { '8.5': { book: 'ME2250', summary: { section: '8.5' } }, '8.5@1': { book: 'ME2250', summary: {}, detail: 1 } },
    'progress:ME2250': { '8.5:123:0': { attempts: 1 } },
    'progress:OLDBOOK': { 'x': { attempts: 2 } },
    cheatsheets: [{ id: 'c1', sections: ['1.1'] }, { id: 'c2', sections: [] }],
    'ai:settings': { provider: 'claude-code' },
  };
  const { set, remove } = planMigration(old);
  const me = migratedSpaceId('ME2250');
  const chem = migratedSpaceId('CHEM');

  it('makes one class per book, with that book as its zyBooks source', () => {
    const spaces = set.spaces as { id: string; name: string; sources: { kind: string; config: { book: string } }[] }[];
    expect(spaces.map((s) => s.name).sort()).toEqual(['CHEM', 'ME2250', 'OLDBOOK']);
    expect(spaces.find((s) => s.id === me)!.sources).toMatchObject([{ kind: 'zybooks', config: { book: 'ME2250' } }]);
    expect(set[SCHEMA_KEY]).toBe(SCHEMA_VERSION);
  });

  it('moves every section, keeping the raw response and the 8.5 labels', () => {
    expect(set[unitStorageKey(me, '8.5')]).toMatchObject({ format: 'zybooks', raw: { r: 85 }, meta: { unit: '8.5', zy: { book: 'ME2250', chapter: 8, section: 5 } } });
    expect((set[indexKey(me)] as { unit: string }[]).map((m) => m.unit).sort()).toEqual(['8.4', '8.5']);
    expect(set[unitStorageKey(chem, '1.1')]).toMatchObject({ raw: { r: 11 } });
  });

  it('moves problems, summaries and progress under the class', () => {
    expect(set[`ai:problems:${me}`]).toEqual({ '8.5': [{ id: 'p1', space: me, section: '8.5' }] });
    expect(set[`ai:summaries:${me}`]).toMatchObject({ '8.5': { space: me }, '8.5@1': { space: me, detail: 1 } });
    expect(set[`progress:${me}`]).toEqual({ '8.5:123:0': { attempts: 1 } });
    expect(set[`progress:${migratedSpaceId('OLDBOOK')}`]).toEqual({ x: { attempts: 2 } });
  });

  it('puts each cheat sheet in the class holding its sections', () => {
    expect(set.cheatsheets).toEqual([
      { id: 'c1', sections: ['1.1'], space: chem },
      { id: 'c2', sections: [], space: expect.any(String) },
    ]);
  });

  it('removes only the old keys it replaced, and leaves settings alone', () => {
    expect(remove).toEqual(expect.arrayContaining(['library:index', 'library:section:ME2250:8.5', 'ai:problems:ME2250', 'ai:summaries:ME2250', 'progress:ME2250']));
    expect(remove).not.toContain('ai:settings');
    expect(set['ai:settings']).toBeUndefined();
  });

  it('does nothing but mark the version on a fresh install', () => {
    const fresh = planMigration({});
    expect(fresh.set.spaces).toEqual([]);
    expect(fresh.remove).toEqual([]);
  });
});

describe('unit labels', () => {
  it('keeps labels unique within a class', () => {
    expect(uniqueLabel('Lecture 3', [])).toBe('Lecture 3');
    expect(uniqueLabel('8.5', ['8.5', '8.5 (2)'])).toBe('8.5 (3)');
    expect(uniqueLabel('  ', [])).toBe('Untitled');
  });
});

describe('markdown notes', () => {
  it('converts the common structures and keeps math for KaTeX', () => {
    const html = markdownToHtml(
      [
        '---',
        'tags: [fluids]',
        '---',
        '# Bernoulli',
        'Along a **streamline**, $p + \\rho V^2/2$ is *constant*.',
        '',
        '$$',
        'p_1 + \\frac12 \\rho V_1^2 = p_2',
        '$$',
        '',
        '- steady',
        '  - incompressible',
        '1. first',
        '',
        '| Fitting | K |',
        '|---|---|',
        '| Elbow | 0.3 |',
        '',
        '> [!note] Watch out',
        '> uses gauge pressure',
        '',
        '```',
        'x < 2',
        '```',
      ].join('\n'),
    );
    expect(html).not.toContain('tags:');
    expect(html).toContain('<h2>Bernoulli</h2>');
    expect(html).toContain('<b>streamline</b>');
    expect(html).toContain('\\(p + \\rho V^2/2\\)');
    expect(html).toContain('<i>constant</i>');
    expect(html).toContain('\\[p_1 + \\frac12 \\rho V_1^2 = p_2\\]');
    expect(html).toMatch(/<ul><li>steady<ul><li>incompressible<\/li><\/ul><\/li><\/ul>\n<ol><li>first<\/li><\/ol>/);
    expect(html).toContain('<td>0.3</td>');
    expect(html).toContain('<blockquote><p><b>Watch out</b>');
    expect(html).toContain('<pre><code>x &lt; 2</code></pre>');
    expect(markdownTitle('intro\n## Week 3: Pipes\n')).toBe('Week 3: Pipes');
  });

  it('maps images through the given resolver', () => {
    expect(markdownToHtml('![plot](img/a.png)', { image: (src) => `asset:x/${src.length}` })).toContain('<img src="asset:x/9" alt="plot">');
    expect(markdownToHtml('![plot](img/a.png)', { image: () => null })).toContain('[image: plot]');
  });
});

describe('PowerPoint text', () => {
  it('reads paragraphs, line breaks and entities', () => {
    const xml = '<p:txBody><a:p><a:r><a:t>Head &amp; loss</a:t></a:r></a:p><a:p><a:r><a:t>line 1</a:t></a:r><a:br/><a:r><a:t>line 2</a:t></a:r></a:p><a:p></a:p></p:txBody>';
    expect(pptxParagraphs(xml)).toEqual(['Head & loss', 'line 1\nline 2']);
  });
});

describe('source names', () => {
  it('gives HuskyCT sources still named “HuskyCT slides” the current name, and leaves others alone', async () => {
    const { memoryStore } = await import('../src/core/dataStore');
    const { useDataStore } = await import('../src/core/store');
    const { getSpace, listSpaces, saveSpace } = await import('../src/core/spaces');
    useDataStore(memoryStore());
    await saveSpace({
      id: 'c9',
      name: 'ME',
      createdAt: '',
      sources: [
        { id: 'h', kind: 'huskyct', name: 'HuskyCT slides', config: {}, lastSync: null },
        { id: 'o', kind: 'onenote', name: 'HuskyCT slides', config: {}, lastSync: null },
      ],
    });
    expect((await getSpace('c9'))!.sources.map((s) => s.name)).toEqual(['HuskyCT', 'HuskyCT slides']);
    expect((await listSpaces())[0]!.sources[0]!.name).toBe('HuskyCT');
  });
});
