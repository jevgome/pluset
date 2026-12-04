import { describe, expect, it } from 'vitest';
import { mapLimited } from '../src/ai/parallel';
import type { AiProvider, JsonRequest } from '../src/ai/provider';
import { withEffort } from '../src/ai/settings';

describe('mapLimited', () => {
  it('keeps order and never exceeds the limit', async () => {
    let active = 0;
    let peak = 0;
    const out = await mapLimited([30, 10, 20, 5, 15], 2, async (ms, i) => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, ms));
      active--;
      return i;
    });
    expect(out).toEqual([0, 1, 2, 3, 4]);
    expect(peak).toBe(2);
  });

  it('handles an empty list', async () => {
    expect(await mapLimited([], 3, async () => 1)).toEqual([]);
  });
});

describe('withEffort', () => {
  const seen: (string | undefined)[] = [];
  const base: AiProvider = {
    id: 'x',
    label: 'x',
    models: [],
    requestJson: async (req: JsonRequest) => {
      seen.push(req.effort);
      return { data: null, model: 'm', usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 } };
    },
    streamText: async () => ({ text: '', model: 'm', usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 } }),
  };
  const req: JsonRequest = { model: 'm', system: '', content: [], schema: {}, maxTokens: 1, effort: 'high' };

  it('overrides each request’s effort, or leaves it alone on default', async () => {
    await withEffort(base, 'low').requestJson(req);
    await withEffort(base, 'default').requestJson(req);
    expect(seen).toEqual(['low', 'high']);
  });
});
