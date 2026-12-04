import { describe, expect, it } from 'vitest';
import type { FileUnit } from '../src/sources/fileUnits';
import { slideVersion } from '../src/sources/slideRender';

const unit = (drawn: boolean): FileUnit => ({ label: 'l', title: 't', blocks: [], assets: [], drawn });

describe('versions of synced slide decks', () => {
  it('keeps drawn slides when they can’t be drawn (as well) right now', () => {
    const v = slideVersion('xid-1|deck.pptx', 'text');
    expect(v.version).toBe('xid-1|deck.pptx|text');
    expect(v.keep('xid-1|deck.pptx|slides2')).toBe(true);
    expect(v.keep('xid-1|deck.pptx|slides3')).toBe(true);
    expect(slideVersion('xid-1|deck.pptx', 'slides2').keep('xid-1|deck.pptx|slides3')).toBe(true);
  });

  it('redraws decks that can now be drawn better, and changed files', () => {
    const v = slideVersion('xid-1|deck.pptx', 'slides4');
    expect(v.keep('xid-1|deck.pptx|slides3')).toBe(false);
    expect(v.keep('xid-1|deck.pptx|text')).toBe(false);
    expect(v.keep('xid-1|deck.pptx|slides2')).toBe(false);
    expect(v.keep('xid-1|deck.pptx|slides')).toBe(false);
    expect(slideVersion('xid-2|deck.pptx', 'text').keep('xid-1|deck.pptx|slides3')).toBe(false);
  });

  it('stores how the deck was actually drawn, so a failed drawing is tried again', () => {
    const v = slideVersion('100:2048', 'slides3', ':');
    expect(v.settle(unit(true))).toBe('100:2048:slides3');
    expect(v.settle(unit(false))).toBe('100:2048:text');
  });
});
