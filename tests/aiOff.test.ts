import { describe, expect, it } from 'vitest';
import { createProvider, DEFAULT_SETTINGS, providerMeta } from '../src/ai/settings';

describe('AI turned off', () => {
  it('has a None choice that makes no provider', () => {
    expect(providerMeta('none').label).toMatch(/None/);
    expect(() => createProvider({ ...DEFAULT_SETTINGS, provider: 'none' })).toThrow(/turned off/);
  });
});
