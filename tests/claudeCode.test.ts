import { afterEach, describe, expect, it, vi } from 'vitest';
import { claudeCodeProvider } from '../src/ai/claudeCode';
import type { JsonRequest } from '../src/ai/provider';

const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
const reply = { data: { a: 1 }, model: 'm', usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 } };
const req = (content: JsonRequest['content']): JsonRequest => ({ model: 'claude-opus-5-5', system: 's', content, schema: {}, maxTokens: 1 });

afterEach(() => vi.unstubAllGlobals());

describe('Claude Code provider', () => {
  it('sends text-only requests as a prompt', async () => {
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => (bodies.push(JSON.parse(String(init.body))), ok(reply)));
    await claudeCodeProvider({ url: 'http://h1', token: 't' }).requestJson(req([{ type: 'text', text: 'hello' }]));
    expect(bodies[0]).toMatchObject({ prompt: 'hello' });
    expect(bodies[0]!.content).toBeUndefined();
  });

  it('sends images and PDFs as content blocks', async () => {
    const calls: { url: string; body: Record<string, unknown> | null }[] = [];
    vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
      calls.push({ url, body: init.body ? JSON.parse(String(init.body)) : null });
      return url.endsWith('/health') ? ok({ ok: true, images: true }) : ok(reply);
    });
    await claudeCodeProvider({ url: 'http://h2', token: 't' }).requestJson(
      req([
        { type: 'text', text: 'look' },
        { type: 'image', mediaType: 'image/png', data: 'AAAA' },
        { type: 'document', mediaType: 'application/pdf', data: 'JVBE', title: 'g.pdf' },
      ]),
    );
    const post = calls.find((c) => c.url.endsWith('/v1/json'))!;
    expect(post.body!.content).toEqual([
      { type: 'text', text: 'look' },
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } },
      { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: 'JVBE' } },
    ]);
    expect(post.body!.prompt).toBe('look');
  });

  it('explains when the helper is too old to pass images', async () => {
    vi.stubGlobal('fetch', async (url: string) => (url.endsWith('/health') ? ok({ ok: true, version: 2 }) : ok(reply)));
    await expect(
      claudeCodeProvider({ url: 'http://h3', token: 't' }).requestJson(req([{ type: 'image', mediaType: 'image/png', data: 'AAAA' }])),
    ).rejects.toThrow(/out of date/);
  });

  it('streams text answers from newline-delimited JSON', async () => {
    const lines = ['{"text":"Hel"}', '{"text":"lo"}', '{"done":true,"text":"Hello","model":"claude-haiku-5-5","usage":{}}'];
    vi.stubGlobal('fetch', async (url: string) => {
      if (url.endsWith('/health')) return ok({ ok: true, images: true, stream: true });
      // Split mid-line, as a network would.
      const all = lines.join('\n') + '\n';
      const body = new ReadableStream({ start: (c) => (c.enqueue(new TextEncoder().encode(all.slice(0, 20))), c.enqueue(new TextEncoder().encode(all.slice(20))), c.close()) });
      return new Response(body, { status: 200 });
    });
    const pieces: string[] = [];
    const r = await claudeCodeProvider({ url: 'http://h4', token: 't' }).streamText({
      model: 'claude-haiku-5-5', system: 's', content: [{ type: 'text', text: 'q' }], maxTokens: 1, onText: (p) => pieces.push(p),
    });
    expect(pieces).toEqual(['Hel', 'lo']);
    expect(r.text).toBe('Hello');
  });

  it('reports an error sent mid-stream, and an out-of-date helper', async () => {
    vi.stubGlobal('fetch', async (url: string) =>
      url.endsWith('/health') ? ok({ ok: true, stream: true }) : new Response('{"text":"a"}\n{"error":"usage limit reached","kind":"rate_limit"}\n', { status: 200 }),
    );
    const sreq = { model: 'claude-haiku-5-5', system: 's', content: [{ type: 'text' as const, text: 'q' }], maxTokens: 1, onText: () => {} };
    await expect(claudeCodeProvider({ url: 'http://h5', token: 't' }).streamText(sreq)).rejects.toMatchObject({ kind: 'rate_limit' });
    vi.stubGlobal('fetch', async () => ok({ ok: true, version: 3, images: true }));
    await expect(claudeCodeProvider({ url: 'http://h6', token: 't' }).streamText(sreq)).rejects.toThrow(/out of date/);
  });
});
