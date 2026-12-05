import { describe, expect, it } from 'vitest';
import { textLayer } from '../src/sources/fileUnits';

// A 720×540 page at scale 1: pdf.js flips y (PDF origin is bottom-left).
const viewport = { width: 720, transform: [1, 0, 0, -1, 0, 540] };
const item = (str: string, x: number, y: number, size: number, width: number, hasEOL = false) => ({
  str, dir: 'ltr', transform: [size, 0, 0, size, x, y], width, height: size, fontName: 'f1', hasEOL,
});
const content = (items: unknown[]) => ({ items, styles: { f1: { ascent: 0.75, descent: -0.25, vertical: false, fontFamily: 'sans-serif' } }, lang: null }) as never;
const r = (x: number) => Math.round(x * 1e5) / 1e5;

describe('textLayer', () => {
  it('places each run by its top-left corner, as fractions of the page width', () => {
    const { items } = textLayer(content([item('Topic 21', 72, 500, 32, 180, true)]), viewport);
    expect(items).toEqual([['Topic 21', 0.1, r((540 - 500 - 24) / 720), r(32 / 720), 0.25, 0, true]]);
  });

  it('leaves out blank runs, but keeps the line break they end', () => {
    const { items } = textLayer(content([item('A', 10, 100, 20, 12), item(' ', 22, 100, 20, 5, true), item('B', 10, 70, 20, 12)]), viewport);
    expect(items.map((i) => [i[0], i[6]])).toEqual([['A', true], ['B', false]]);
  });
});
