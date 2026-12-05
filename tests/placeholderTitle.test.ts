import { describe, expect, it } from 'vitest';
import { isPlaceholderTitle, titleAddsToLabel } from '../src/core/model';

describe('placeholder titles', () => {
  it('recognizes the titles PowerPoint fills in for unnamed files', () => {
    for (const t of ['PowerPoint Presentation', 'PowerPoint Presentation - Slide 1', 'Slide 1', 'Microsoft PowerPoint Presentation', 'Presentation1', 'Untitled'])
      expect(isPlaceholderTitle(t)).toBe(true);
  });

  it('keeps real titles, even ones mentioning slides', () => {
    for (const t of ['Link Layer', 'Slide rules and logarithms', 'Topic 21: Link Layer', 'Presentation skills'])
      expect(isPlaceholderTitle(t)).toBe(false);
  });

  it('leaves placeholders out of the sidebar', () => {
    expect(titleAddsToLabel('Topic 21', 'PowerPoint Presentation - Slide 1')).toBe(false);
    expect(titleAddsToLabel('Topic 21', 'Link Layer')).toBe(true);
  });
});
