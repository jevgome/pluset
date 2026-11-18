import { describe, expect, it } from 'vitest';
import { cleanSummary, summaryInstructions } from '../src/ai/summary';

describe('section summaries', () => {
  it('cleans model output', () => {
    const s = cleanSummary(
      {
        title: '',
        overview: ' Minor losses. ',
        blocks: [
          { kind: 'equation', title: 'Loss', text: '', latex: '$$h_L = K_L V^2/2g$$', items: ['\\(K_L\\): loss coefficient', ''], conditions: [], rows: [] },
          { kind: 'mystery', title: '', text: 'Falls back to a paragraph.', latex: '', items: [], conditions: [], rows: [] },
          { kind: 'table', title: 'Table 8.5.1', text: '', latex: '', items: [], conditions: [], rows: [['Fitting', 'K'], ['Elbow', 0.3]] },
          { kind: 'note', title: '', text: '', latex: '', items: [], conditions: [], rows: [] },
        ],
        key_points: ['a', ''],
      },
      '8.5',
      'Minor losses',
    );
    expect(s.title).toBe('Minor losses');
    expect(s.section).toBe('8.5');
    expect(s.overview).toBe('Minor losses.');
    expect(s.blocks).toHaveLength(3);
    expect(s.blocks[0]).toMatchObject({ latex: 'h_L = K_L V^2/2g', items: ['\\(K_L\\): loss coefficient'] });
    expect(s.blocks[1]!.kind).toBe('paragraph');
    expect(s.blocks[2]!.rows).toEqual([['Fitting', 'K'], ['Elbow', '0.3']]);
    expect(s.key_points).toEqual(['a']);
  });

  it('asks for notes, assumptions and figures in words', () => {
    const t = summaryInstructions('8.5', 'Minor losses');
    expect(t).toContain('section 8.5 (Minor losses)');
    expect(t).toMatch(/Note boxes/);
    expect(t).toMatch(/will not see any pictures/);
    expect(t).toMatch(/assumption/);
  });
});
