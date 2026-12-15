// OneNote through the Pluset helper: the helper's bridge (with a fake PowerShell), its routes,
// and the extension's side of them.

import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
// @ts-expect-error plain JS module without types
import { encodedScript, onenote, OneNoteError as HelperOneNoteError } from '../helper/onenote.mjs';
// @ts-expect-error plain JS module without types
import { createHelper } from '../helper/server.mjs';

const token = 'test-token-0123456789abcdefghijklmnop';
let access: { url: string; token: string } | null = null;
vi.mock('../src/sources/converterAccess', () => ({ converterAccess: async () => access }));

const { helperOneNoteBridge } = await import('../src/sources/onenoteHelper');
const { OneNoteError } = await import('../src/sources/onenote');

describe('helper OneNote bridge', () => {
  it('passes the command and ids to the script, UTF-16 encoded', () => {
    const decoded = Buffer.from(encodedScript('param()', 'export', ['{A}']), 'base64').toString('utf16le');
    expect(decoded).toContain('param()');
    expect(decoded).toContain("'export'");
    expect(decoded).toContain("'{A}'");
  });

  it('says OneNote needs Windows when there is no PowerShell', async () => {
    const b = onenote({ powershell: () => null });
    expect(b.available()).toBe(false);
    await expect(b.list()).rejects.toMatchObject({ kind: 'no_windows' });
  });

  it('reads the exported PDF and removes the script’s folder', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pluset-onenote-'));
    writeFileSync(join(dir, 'p.pdf'), '%PDF-1.7 fake');
    const b = onenote({ powershell: () => 'ps', toLocal: (p: string) => p, runScript: async () => ({ files: [join(dir, 'p.pdf')], dir }) });
    expect(Buffer.from(await b.exportPage('{A}')).toString()).toBe('%PDF-1.7 fake');
    expect(existsSync(dir)).toBe(false);
  });

  it('explains a missing page, and still cleans up', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pluset-onenote-'));
    const b = onenote({ powershell: () => 'ps', toLocal: (p: string) => p, runScript: async () => ({ error: 'failed', message: 'Exception from HRESULT: 0x80042014', dir }) });
    const e = await b.exportPage('{gone}').catch((x: unknown) => x);
    expect(e).toBeInstanceOf(HelperOneNoteError);
    expect(e).toMatchObject({ kind: 'missing' });
    expect(existsSync(dir)).toBe(false);
  });
});

describe('helper OneNote routes, and the extension’s bridge to them', () => {
  let server: import('node:http').Server;
  const items = [{ id: '{P}', kind: 'page', name: 'Lecture 1', path: ['ME', 'Notes'] }];
  const fake = {
    available: () => true,
    list: async () => items,
    exportPage: async (id: string) => {
      if (id === '{gone}') throw new HelperOneNoteError('That page isn’t in OneNote any more.', 'missing');
      return Buffer.from('%PDF-1.7 page');
    },
  };

  beforeAll(async () => {
    server = createHelper({ token, run: async () => ({}), onenote: fake });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    access = { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, token };
  });
  afterAll(() => server.close());

  it('says in /health that OneNote can be reached', async () => {
    const res = await fetch(`${access!.url}/health`, { headers: { authorization: `Bearer ${token}` } });
    expect(await res.json()).toMatchObject({ onenote: true });
  });

  it('lists and exports pages', async () => {
    const bridge = helperOneNoteBridge();
    expect(await bridge.list()).toEqual(items);
    expect(Buffer.from(await bridge.exportPage('{P}')).toString()).toBe('%PDF-1.7 page');
  });

  it('passes OneNote’s own explanation on', async () => {
    const e = await helperOneNoteBridge().exportPage('{gone}').catch((x: unknown) => x);
    expect(e).toBeInstanceOf(OneNoteError);
    expect((e as Error).message).toBe('That page isn’t in OneNote any more.');
  });

  it('refuses an export without an id', async () => {
    const res = await fetch(`${access!.url}/v1/onenote/export`, { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: '{}' });
    expect(res.status).toBe(400);
  });

  it('says to start the helper when it isn’t there', async () => {
    const saved = access;
    access = { url: 'http://127.0.0.1:1', token };
    try {
      await expect(helperOneNoteBridge().list()).rejects.toThrow(/Pluset helper/);
    } finally {
      access = saved;
    }
  });
});
