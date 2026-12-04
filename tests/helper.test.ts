import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// @ts-expect-error plain JS module without types
import { buildArgs, parseResult, runClaude, streamInput, streamResult, textDelta } from '../helper/claude.mjs';
// @ts-expect-error plain JS module without types
import { createHelper, validContent } from '../helper/server.mjs';
// @ts-expect-error plain JS module without types
import { convertToPdf, copyFonts, findSoffice, fontConfig, windowsFontDirs } from '../helper/convert.mjs';

describe('buildArgs', () => {
  it('runs tool-less, structured, without session persistence', () => {
    const args: string[] = buildArgs({ model: 'claude-opus-5-5', system: 'sys', schema: { type: 'object' }, effort: 'high' });
    expect(args).toEqual([
      '-p', '--output-format', 'json', '--json-schema', '{"type":"object"}', '--tools', '', '--system-prompt', 'sys',
      '--model', 'claude-opus-5-5', '--no-session-persistence', '--strict-mcp-config', '--effort', 'high',
    ]);
  });
});

describe('streaming text', () => {
  it('asks for partial messages and no schema', () => {
    const args: string[] = buildArgs({ model: 'claude-opus-5-5', system: 's', partial: true });
    expect(args.slice(0, 5)).toEqual(['-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages']);
    expect(args).not.toContain('--json-schema');
  });

  it('reads only text deltas', () => {
    expect(textDelta('{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"ab"}}}')).toBe('ab');
    expect(textDelta('{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"thinking_delta","thinking":"ab"}}}')).toBeNull();
    expect(textDelta('{"type":"assistant"}')).toBeNull();
    expect(textDelta('not json')).toBeNull();
  });

  it('returns the result text as data', () => {
    expect(parseResult(JSON.stringify({ subtype: 'success', is_error: false, result: 'plain words' }), { text: true }).data).toBe('plain words');
  });
});

describe('parseResult', () => {
  it('reads structured output and usage', () => {
    const out = JSON.stringify({
      type: 'result', subtype: 'success', is_error: false, result: '{"a":1}', structured_output: { a: 1 },
      usage: { input_tokens: 5, output_tokens: 7, cache_read_input_tokens: 2, cache_creation_input_tokens: 3 },
      modelUsage: { 'claude-opus-5-5': {} },
    });
    expect(parseResult(out)).toEqual({
      data: { a: 1 },
      model: 'claude-opus-5-5',
      usage: { inputTokens: 5, outputTokens: 7, cacheReadTokens: 2, cacheWriteTokens: 3 },
    });
  });

  it('falls back to parsing the result text', () => {
    expect(parseResult(JSON.stringify({ subtype: 'success', is_error: false, result: '{"b":2}' })).data).toEqual({ b: 2 });
  });

  it('classifies errors', () => {
    expect(() => parseResult(JSON.stringify({ subtype: 'success', is_error: true, result: 'Claude usage limit reached' }))).toThrow(
      expect.objectContaining({ kind: 'rate_limit' }),
    );
    expect(() => parseResult('not json')).toThrow(expect.objectContaining({ kind: 'bad_output' }));
  });
});

describe('runClaude with a fake claude binary', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pluset-test-'));
  const fake = join(dir, 'claude');
  writeFileSync(
    fake,
    `#!/usr/bin/env node
let input = '';
process.stdin.on('data', (d) => (input += d));
process.stdin.on('end', () => {
  const args = process.argv.slice(2);
  if (input.includes('SLEEP')) return setTimeout(() => {}, 60000);
  if (args.includes('--include-partial-messages')) {
    const delta = (text) => JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } } });
    process.stdout.write(delta('Hel') + '\\n' + JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'x' } } }) + '\\n');
    return setTimeout(() => {
      process.stdout.write(delta('lo ' + (args.includes('--json-schema') ? 'SCHEMA' : 'plain')) + '\\n');
      console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'Hello', usage: {} }));
    }, 50);
  }
  console.log(JSON.stringify({ subtype: 'success', is_error: false, result: '', structured_output: { prompt: input, toolsArg: args[args.indexOf('--tools') + 1], cwdEmpty: require('fs').readdirSync('.').length === 0 }, usage: {} }));
});
`,
  );
  chmodSync(fake, 0o755);

  it('passes the prompt on stdin, disables tools and runs in an empty directory', async () => {
    const r = await runClaude({ bin: fake, model: 'claude-haiku-5-5', system: 's', schema: {}, prompt: 'hello book' });
    expect(r.data).toEqual({ prompt: 'hello book', toolsArg: '', cwdEmpty: true });
  });

  it('kills the run when aborted or timed out', async () => {
    const controller = new AbortController();
    const p = runClaude({ bin: fake, model: 'claude-haiku-5-5', system: 's', schema: {}, prompt: 'SLEEP', signal: controller.signal });
    setTimeout(() => controller.abort(), 200);
    await expect(p).rejects.toMatchObject({ kind: 'cancelled' });
    await expect(runClaude({ bin: fake, model: 'claude-haiku-5-5', system: 's', schema: {}, prompt: 'SLEEP', timeoutMs: 300 })).rejects.toMatchObject({ kind: 'timeout' });
  });

  it('streams a plain-text answer piece by piece', async () => {
    const pieces: string[] = [];
    const r = await runClaude({ bin: fake, model: 'claude-haiku-5-5', system: 's', prompt: 'hi', onText: (t: string) => pieces.push(t) });
    expect(pieces).toEqual(['Hel', 'lo plain']);
    expect(r.data).toBe('Hello');
  });

  it('reports a missing claude command clearly', async () => {
    await expect(runClaude({ bin: join(dir, 'nope'), model: 'claude-haiku-5-5', system: 's', schema: {}, prompt: 'x' })).rejects.toMatchObject({ kind: 'not_found' });
  });
});

describe('helper server', () => {
  const token = 'test-token-0123456789abcdefghijklmnop';
  let base = '';
  let server: import('node:http').Server;
  const calls: unknown[] = [];

  beforeAll(async () => {
    server = createHelper({
      token,
      run: async (job: { model: string; prompt: string; signal: AbortSignal }) => {
        calls.push(job.model);
        if (job.prompt === 'LIMIT') throw Object.assign(new Error('usage limit reached'), { kind: 'rate_limit' });
        return { data: { ok: true, prompt: job.prompt }, model: job.model, usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 } };
      },
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => server.close());

  const post = (body: unknown, headers: Record<string, string> = {}) =>
    fetch(`${base}/v1/json`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  const job = { model: 'claude-opus-5-5', system: 's', schema: { type: 'object' }, effort: 'high', prompt: 'p' };

  it('requires the token', async () => {
    expect((await fetch(`${base}/health`)).status).toBe(401);
    expect((await fetch(`${base}/health`, { headers: { authorization: 'Bearer wrong' } })).status).toBe(401);
    expect((await fetch(`${base}/health`, { headers: { authorization: `Bearer ${token}` } })).status).toBe(200);
  });

  it('refuses requests from web pages even with the token', async () => {
    const res = await post(job, { origin: 'https://evil.example' });
    expect(res.status).toBe(403);
  });

  it('accepts the extension and returns the result', async () => {
    const res = await post(job, { origin: 'chrome-extension://abcdefghijklmnop' });
    expect(res.status).toBe(200);
    expect((await res.json()).data).toEqual({ ok: true, prompt: 'p' });
  });

  it('validates the request', async () => {
    expect((await post({ ...job, model: 'gpt-x' })).status).toBe(400);
    expect((await post({ ...job, effort: 'max' })).status).toBe(400);
    expect((await post({ ...job, schema: null })).status).toBe(400);
  });

  it('passes errors through with a kind', async () => {
    const res = await post({ ...job, prompt: 'LIMIT' });
    expect(res.status).toBe(429);
    expect(await res.json()).toMatchObject({ kind: 'rate_limit' });
  });
});

describe('helper text streaming', () => {
  it('sends pieces as newline-delimited JSON, then the end or an error', async () => {
    const token = 'd'.repeat(32);
    const server = createHelper({
      token,
      run: async (job: { prompt: string; schema?: unknown; onText: (t: string) => void }) => {
        if (job.schema !== undefined) throw new Error('schema sent in text mode');
        job.onText('Hi ');
        job.onText('there');
        if (job.prompt === 'FAIL') throw Object.assign(new Error('usage limit reached'), { kind: 'rate_limit' });
        return { data: 'Hi there', model: 'claude-haiku-5-5', usage: {} };
      },
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
    const ask = async (prompt: string) => {
      const res = await fetch(`${base}/v1/text`, { method: 'POST', headers, body: JSON.stringify({ model: 'claude-haiku-5-5', system: 's', prompt }) });
      return { status: res.status, lines: (await res.text()).trim().split('\n').map((l) => JSON.parse(l)) };
    };
    try {
      expect(await ask('p')).toEqual({
        status: 200,
        lines: [{ text: 'Hi ' }, { text: 'there' }, { done: true, text: 'Hi there', model: 'claude-haiku-5-5', usage: {} }],
      });
      expect((await ask('FAIL')).lines.at(-1)).toEqual({ error: 'usage limit reached', kind: 'rate_limit' });
      expect(await (await fetch(`${base}/health`, { headers })).json()).toMatchObject({ stream: true });
    } finally {
      server.close();
    }
  });
});

describe('helper concurrency', () => {
  it('runs up to maxParallel Claude Code runs at once and queues the rest', async () => {
    const token = 't'.repeat(32);
    let active = 0;
    let peak = 0;
    const run = async () => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 60));
      active--;
      return { data: {}, model: 'm', usage: {} };
    };
    const server = createHelper({ token, run, maxParallel: 2 });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      const body = JSON.stringify({ model: 'claude-opus-5-5', system: 's', schema: { type: 'object' }, prompt: 'p' });
      const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
      const results = await Promise.all(Array.from({ length: 5 }, () => fetch(`${base}/v1/json`, { method: 'POST', headers, body })));
      expect(results.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
      expect(peak).toBe(2);
      expect(await (await fetch(`${base}/health`, { headers })).json()).toMatchObject({ maxParallel: 2 });
    } finally {
      server.close();
    }
  });
});

describe('images and PDFs', () => {
  it('switches to stream-json input and output when content blocks are sent', () => {
    const args: string[] = buildArgs({ model: 'claude-opus-5-5', system: 's', schema: {}, stream: true });
    expect(args.slice(0, 6)).toEqual(['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose']);
    expect(args).toContain('--tools');
    expect(args[args.indexOf('--tools') + 1]).toBe('');
  });

  it('wraps content as one user message and finds the result line', () => {
    const blocks = [{ type: 'text', text: 'hi' }];
    expect(JSON.parse(streamInput(blocks))).toEqual({ type: 'user', message: { role: 'user', content: blocks } });
    const out = ['{"type":"system"}', '{"type":"assistant"}', '{"type":"result","subtype":"success","structured_output":{"a":1}}', ''].join('\n');
    expect(parseResult(streamResult(out)).data).toEqual({ a: 1 });
  });

  it('accepts only text and base64 images and PDFs', () => {
    const img = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0K' }, extra: 1 };
    const pdf = { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: 'JVBERi0=' } };
    expect(validContent([{ type: 'text', text: 'a' }, img, pdf])).toEqual([
      { type: 'text', text: 'a' },
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0K' } },
      pdf,
    ]);
    expect(validContent([{ type: 'image', source: { type: 'url', url: 'https://x' } }])).toBeNull();
    expect(validContent([{ type: 'image', source: { type: 'base64', media_type: 'image/svg+xml', data: 'AA==' } }])).toBeNull();
    expect(validContent([{ type: 'document', source: { type: 'base64', media_type: 'text/html', data: 'AA==' } }])).toBeNull();
    expect(validContent([{ type: 'tool_result', content: 'x' }])).toBeNull();
    expect(validContent('nope')).toBeNull();
  });

  it('passes validated content to the run', async () => {
    const token = 'c'.repeat(32);
    let got: unknown = null;
    const server = createHelper({ token, run: async (job: { content?: unknown }) => ((got = job.content), { data: {}, model: 'm', usage: {} }) });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
      const job = { model: 'claude-opus-5-5', system: 's', schema: { type: 'object' }, prompt: 'p' };
      const content = [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0K' } }];
      expect((await fetch(`${base}/v1/json`, { method: 'POST', headers, body: JSON.stringify({ ...job, content }) })).status).toBe(200);
      expect(got).toEqual(content);
      expect((await fetch(`${base}/v1/json`, { method: 'POST', headers, body: JSON.stringify({ ...job, content: [{ type: 'image', source: { type: 'url', url: 'x' } }] }) })).status).toBe(400);
      expect(await (await fetch(`${base}/health`, { headers })).json()).toMatchObject({ images: true });
    } finally {
      server.close();
    }
  });
});

describe('slides to PDF', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pluset-office-'));
  const fake = join(dir, 'soffice');
  // Writes "<input name>.pdf" into --outdir, like LibreOffice, containing the input's size and its own args.
  writeFileSync(
    fake,
    `#!/usr/bin/env node
const fs = require('fs'), path = require('path');
const args = process.argv.slice(2);
if (args[0] === '--version') process.exit(0);
const input = args.at(-1), out = args[args.indexOf('--outdir') + 1];
fs.writeFileSync(path.join(out, path.basename(input).replace(/\\.pptx$/, '.pdf')), '%PDF ' + fs.statSync(input).size + ' ' + args.filter((a) => a.startsWith('--')).join(' '));
`,
  );
  chmodSync(fake, 0o755);

  it('finds LibreOffice, or reports it missing', async () => {
    expect(await findSoffice([join(dir, 'missing'), fake])).toBe(fake);
    expect(await findSoffice([join(dir, 'missing')])).toBeNull();
  });

  it('converts headless, in its own directory, and returns the PDF', async () => {
    const pdf: Buffer = await convertToPdf({ bin: fake, bytes: Buffer.from('PK\u0003\u0004slides') });
    expect(pdf.toString()).toBe('%PDF 10 --headless --norestore --convert-to --outdir');
  });

  it('serves conversions to the extension and refuses non-PowerPoint files', async () => {
    const token = 'f'.repeat(32);
    let env: unknown;
    const server = createHelper({
      token,
      soffice: 'soffice',
      fonts: async () => ({ FONTCONFIG_FILE: '/x/fonts.conf' }),
      convert: async (job: { bytes: Buffer; env: unknown }) => ((env = job.env), Buffer.from(`%PDF of ${job.bytes.length}`)),
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/octet-stream' };
    try {
      const ok = await fetch(`${base}/v1/convert`, { method: 'POST', headers, body: Buffer.from('PK\u0003\u0004abcd') });
      expect(ok.headers.get('content-type')).toBe('application/pdf');
      expect(await ok.text()).toBe('%PDF of 8');
      expect(env).toEqual({ FONTCONFIG_FILE: '/x/fonts.conf' });
      expect((await fetch(`${base}/v1/convert`, { method: 'POST', headers, body: '<html>' })).status).toBe(400);
      expect((await fetch(`${base}/v1/convert`, { method: 'POST', body: 'PK' })).status).toBe(401);
      expect(await (await fetch(`${base}/health`, { headers })).json()).toMatchObject({ convert: true });
    } finally {
      server.close();
    }
  });
});

describe('Windows fonts for slides', () => {
  it('finds the system, user and Office font folders under a Windows drive', () => {
    const root = mkdtempSync(join(tmpdir(), 'pluset-drive-'));
    const make = (...p: string[]) => mkdirSync(join(root, ...p), { recursive: true });
    make('Windows', 'Fonts');
    make('Users', 'ana', 'AppData', 'Local', 'Microsoft', 'Windows', 'Fonts');
    make('Users', 'ana', 'AppData', 'Local', 'Microsoft', 'FontCache', '4', 'CloudFonts');
    make('Users', 'Public');
    const local = join(root, 'Users', 'ana', 'AppData', 'Local', 'Microsoft');
    expect(windowsFontDirs(root)).toEqual([join(root, 'Windows', 'Fonts'), join(local, 'Windows', 'Fonts'), join(local, 'FontCache', '4', 'CloudFonts')]);
    expect(windowsFontDirs(join(root, 'nothing'))).toEqual([]);
  });

  it('adds them to the system fonts in a fontconfig file of its own', () => {
    const conf: string = fontConfig(['/mnt/c/Windows/Fonts', '/a & b'], '/home/u/.cache/pluset/fontconfig');
    expect(conf).toContain('<include ignore_missing="yes">/etc/fonts/fonts.conf</include>');
    expect(conf).toContain('<dir>/mnt/c/Windows/Fonts</dir>');
    expect(conf).toContain('<dir>/a &amp; b</dir>');
    expect(conf).toContain('<cachedir>/home/u/.cache/pluset/fontconfig</cachedir>');
  });
});

describe('copying Windows fonts', () => {
  it('copies new and changed font files, and drops copies whose original is gone', () => {
    const src = mkdtempSync(join(tmpdir(), 'pluset-winfonts-'));
    const into = join(mkdtempSync(join(tmpdir(), 'pluset-local-')), 'fonts');
    writeFileSync(join(src, 'aptos.ttf'), 'A');
    writeFileSync(join(src, 'msgothic.ttc'), 'B');
    writeFileSync(join(src, 'readme.txt'), 'not a font');
    const first = copyFonts([src], into);
    expect(first).toEqual({ local: [join(into, '0')], copied: 2 });
    expect(readdirSync(join(into, '0')).sort()).toEqual(['aptos.ttf', 'msgothic.ttc']);
    expect(copyFonts([src], into).copied).toBe(0); // unchanged: nothing copied again
    writeFileSync(join(src, 'aptos.ttf'), 'AA');
    rmSync(join(src, 'msgothic.ttc'));
    expect(copyFonts([src], into).copied).toBe(1);
    expect(readdirSync(join(into, '0'))).toEqual(['aptos.ttf']);
    expect(readFileSync(join(into, '0', 'aptos.ttf'), 'utf8')).toBe('AA');
  });

  it('keeps using a LibreOffice profile, and starts it over if a conversion fails', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pluset-office2-'));
    const fake = join(dir, 'soffice');
    // Fails once if the profile holds a "broken" marker; records each profile it was given.
    writeFileSync(
      fake,
      `#!/usr/bin/env node
const fs = require('fs'), path = require('path');
const args = process.argv.slice(2);
const profile = decodeURIComponent(args.find((a) => a.startsWith('-env:UserInstallation=')).split('file://')[1]);
fs.mkdirSync(profile, { recursive: true });
if (fs.existsSync(path.join(profile, 'broken'))) process.exit(1);
fs.appendFileSync(path.join(profile, 'runs'), 'x');
const out = args[args.indexOf('--outdir') + 1];
fs.writeFileSync(path.join(out, 'slides.pdf'), '%PDF');
`,
    );
    chmodSync(fake, 0o755);
    const profile = join(dir, 'profile');
    const bytes = Buffer.from('PK');
    await convertToPdf({ bin: fake, bytes, profile });
    await convertToPdf({ bin: fake, bytes, profile });
    expect(readFileSync(join(profile, 'runs'), 'utf8')).toBe('xx'); // the same profile both times
    writeFileSync(join(profile, 'broken'), '');
    expect((await convertToPdf({ bin: fake, bytes, profile })).toString()).toBe('%PDF');
    expect(readFileSync(join(profile, 'runs'), 'utf8')).toBe('x'); // started over
  });
});
