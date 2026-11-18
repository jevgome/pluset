import { describe, expect, it } from 'vitest';
import { cleanSummary, detailLevel, summaryInstructions, summaryKey } from '../src/ai/summary';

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

  it('scales the instructions with the detail level', () => {
    const essentials = summaryInstructions('8.5', 'Minor losses', 1);
    expect(essentials).toMatch(/ESSENTIALS/);
    expect(essentials).toMatch(/under 5 minutes/);
    expect(essentials).not.toMatch(/nothing important may be lost/);
    expect(summaryInstructions('8.5', 'Minor losses', 4)).toMatch(/DETAILED[\s\S]*nothing important may be lost/);
    expect(summaryInstructions('8.5', 'Minor losses')).toBe(summaryInstructions('8.5', 'Minor losses', 5));
  });

  it('keeps complete summaries under the plain label so older saves still load', () => {
    expect(summaryKey('8.5', 5)).toBe('8.5');
    expect(summaryKey('8.5', 1)).toBe('8.5@1');
    expect(detailLevel(0).level).toBe(1);
    expect(detailLevel(9).level).toBe(5);
  });
});
