import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/agent/tools', async (orig) => {
  const real = await orig<typeof import('../src/agent/tools')>();
  return {
    ...real,
    runTool: vi.fn(async (_host: unknown, call: { tool: string; items: string[] }) => {
      if (call.tool === 'open_items' && call.items[0] === 'nope') throw new Error('No item matches "nope".');
      return { text: `ran ${call.tool}`, activity: `Did ${call.tool}` };
    }),
    screenState: vi.fn(async () => 'Class: Fluids'),
  };
});

import { MAX_STEPS, runAgent, type ChatTurn } from '../src/agent/agent';
import { matchItems, sheetText, type AgentHost } from '../src/agent/tools';
import type { AiProvider } from '../src/ai/provider';
import { DEFAULT_SETTINGS } from '../src/ai/settings';
import type { UnitMeta } from '../src/core/storage';

const meta = (unit: string, title: string): UnitMeta => ({ space: 's', unit, title, source: 'z', order: 0, fetchedAt: 't' });
const metas = [meta('8.4', 'Major losses'), meta('8.5', 'Minor losses'), meta('Lecture 3', 'Bernoulli equation'), meta('18.4', 'Pumps')];

describe('matchItems', () => {
  it('matches a label exactly before anything containing it', () => {
    expect(matchItems(metas, ['8.4']).map((m) => m.unit)).toEqual(['8.4']);
  });
  it('matches by title, then by part of the name', () => {
    expect(matchItems(metas, ['minor losses', 'bernoulli']).map((m) => m.unit)).toEqual(['8.5', 'Lecture 3']);
  });
  it('drops repeats and blanks', () => {
    expect(matchItems(metas, ['8.5', 'Minor losses', ' ']).map((m) => m.unit)).toEqual(['8.5']);
  });
  it('names what it can’t find', () => {
    expect(() => matchItems(metas, ['8.4', 'turbines'])).toThrow(/"turbines"/);
  });
});

/** A provider that answers each step with the next of `replies`, keeping what it was sent. */
function fakeProvider(replies: unknown[]) {
  const sent: string[] = [];
  const provider = {
    requestJson: vi.fn(async (req: { content: { type: string; text?: string }[] }) => {
      sent.push(req.content.map((c) => c.text ?? '').join('\n'));
      const data = replies.shift() ?? { message: 'out of replies', calls: [] };
      return { data, usage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 }, model: 'm' };
    }),
  } as unknown as AiProvider;
  return { provider, sent };
}

const call = (tool: string, items: string[] = []) => ({ tool, class: '', items, text: '', number: 0 });
const host = {} as AgentHost;
const settings = { ...DEFAULT_SETTINGS, sendImages: false };
const ask = (text: string): ChatTurn[] => [{ role: 'student', text }];

describe('runAgent', () => {
  it('answers straight away when no tools are needed', async () => {
    const { provider } = fakeProvider([{ message: 'Hi!', calls: [] }]);
    const res = await runAgent({ host, history: ask('hello'), settings, provider, onStep: () => {}, signal: new AbortController().signal });
    expect(res).toMatchObject({ answer: 'Hi!', did: [], steps: 1 });
  });

  it('runs the calls, shows each, and hands the results to the next step', async () => {
    const { provider, sent } = fakeProvider([
      { message: 'Looking', calls: [call('search'), call('open_items', ['8.4'])] },
      { message: 'Here it is.', calls: [] },
    ]);
    const steps: string[] = [];
    const res = await runAgent({ host, history: ask('find losses'), settings, provider, onStep: (s) => steps.push(s.activity ?? `note: ${s.note}`), signal: new AbortController().signal });
    expect(res).toMatchObject({ answer: 'Here it is.', did: ['Did search', 'Did open_items'], steps: 2 });
    expect(steps).toEqual(['note: Looking', 'Did search', 'Did open_items']);
    expect(sent[1]).toContain('ran open_items');
    expect(sent[1]).toContain('Class: Fluids');
    expect(res.usage.inputTokens).toBe(20);
  });

  it('passes a tool’s failure to the model instead of stopping', async () => {
    const { provider, sent } = fakeProvider([{ message: '', calls: [call('open_items', ['nope'])] }, { message: 'Couldn’t find it.', calls: [] }]);
    const res = await runAgent({ host, history: ask('open nope'), settings, provider, onStep: () => {}, signal: new AbortController().signal });
    expect(sent[1]).toMatch(/failed: No item matches "nope"/);
    expect(res.answer).toBe('Couldn’t find it.');
  });

  it('stops at the step limit, telling the model it’s the last step', async () => {
    const { provider, sent } = fakeProvider(Array.from({ length: MAX_STEPS }, (_, i) => ({ message: `try ${i + 1}`, calls: [call('search')] })));
    const res = await runAgent({ host, history: ask('loop'), settings, provider, onStep: () => {}, signal: new AbortController().signal });
    expect(res.steps).toBe(MAX_STEPS);
    expect(res.answer).toBe(`try ${MAX_STEPS}`);
    expect(sent[MAX_STEPS - 1]).toContain('last step');
  });

  it('drops calls to tools that don’t exist', async () => {
    const { provider } = fakeProvider([{ message: 'Done', calls: [call('format_disk')] }]);
    const res = await runAgent({ host, history: ask('x'), settings, provider, onStep: () => {}, signal: new AbortController().signal });
    expect(res).toMatchObject({ answer: 'Done', steps: 1 });
  });

  it('keeps earlier turns in the cached head', async () => {
    const { provider, sent } = fakeProvider([{ message: 'ok', calls: [] }]);
    const history: ChatTurn[] = [{ role: 'student', text: 'first' }, { role: 'assistant', text: 'answer one', did: ['Opened 8.4'] }, { role: 'student', text: 'second' }];
    await runAgent({ host, history, settings, provider, onStep: () => {}, signal: new AbortController().signal });
    expect(sent[0]).toContain('answer one');
    expect(sent[0]).toContain('Opened 8.4');
    expect(sent[0]).toContain('second');
  });

  it('stops when cancelled', async () => {
    const c = new AbortController();
    c.abort();
    const { provider } = fakeProvider([]);
    await expect(runAgent({ host, history: ask('x'), settings, provider, onStep: () => {}, signal: c.signal })).rejects.toMatchObject({ kind: 'cancelled' });
  });
});

describe('sheetText', () => {
  it('gives every entry with its math, conditions and source', () => {
    const text = sheetText({
      id: 'a', space: 's', createdAt: '2026-12-01T10:00:00Z', model: 'm', guideName: 'Exam 2 guide', sections: ['8.4', '8.5'], focus: 'pipes only',
      paper: 'letter', columns: 4, maxPages: 1,
      sheet: {
        title: 'Pipe flow',
        groups: [{ heading: 'Losses', items: [{ kind: 'equation', name: 'Darcy–Weisbach', latex: 'h_L = f \\frac{L}{D}\\frac{V^2}{2g}', text: 'major head loss', conditions: ['fully developed'], source: '8.4' }] }],
        missing_topics: ['pumps'],
      },
    });
    expect(text).toContain('"Pipe flow" (2026-12-01; from 8.4, 8.5; study guide "Exam 2 guide"; instructions: pipes only; 1 page limit; 1 entries)');
    expect(text).toContain('## Losses');
    expect(text).toContain('- [equation] Darcy–Weisbach: $$h_L = f \\frac{L}{D}\\frac{V^2}{2g}$$ — major head loss (when: fully developed) [8.4]');
    expect(text).toContain("didn't explain: pumps");
  });
});
