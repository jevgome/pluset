import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain JS module
import { findClaude, locateClaude } from '../helper/claude.mjs';
// @ts-expect-error plain JS module
import { createHelper } from '../helper/server.mjs';
// @ts-expect-error plain JS module
import { officeCandidates } from '../helper/convert.mjs';
// @ts-expect-error plain JS module
import { frame, reader } from '../helper/native.mjs';
// @ts-expect-error plain JS module
import { findExtensionIds, hostManifest } from '../scripts/helper-service.mjs';

const tmp = () => mkdtempSync(join(tmpdir(), 'pluset-native-'));

describe('native messaging framing', () => {
  it('reads back what it writes, even split across chunks', () => {
    const got: unknown[] = [];
    const read = reader((m: unknown) => got.push(m));
    const bytes = Buffer.concat([frame({ type: 'ready', url: 'http://localhost:1', token: 'é' }), frame({ type: 'pong' })]);
    for (let i = 0; i < bytes.length; i += 5) read(bytes.subarray(i, i + 5));
    expect(got).toEqual([{ type: 'ready', url: 'http://localhost:1', token: 'é' }, { type: 'pong' }]);
  });
});

describe('finding the extension in browser profiles', () => {
  const profiles = (settings: Record<string, unknown>) => {
    const dir = tmp();
    mkdirSync(join(dir, 'Default'));
    mkdirSync(join(dir, 'Profile 2'));
    writeFileSync(join(dir, 'Default', 'Secure Preferences'), JSON.stringify({ extensions: { settings } }));
    writeFileSync(join(dir, 'Profile 2', 'Preferences'), JSON.stringify({ extensions: { settings: { bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb: { path: '/other/dist' } } } }));
    return dir;
  };

  it('matches the dist folder', () => {
    const dir = profiles({ aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa: { path: '/home/me/pluset/dist/' }, cccccccccccccccccccccccccccccccc: { path: 'internal' } });
    expect(findExtensionIds(dir, '/home/me/pluset/dist')).toEqual(['aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa']);
  });

  it('matches a WSL folder as Windows Chrome sees it', () => {
    const dir = profiles({ aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa: { path: '\\\\wsl.localhost\\Ubuntu\\home\\me\\Pluset\\dist' } });
    expect(findExtensionIds(dir, '/home/me/pluset/dist', true)).toEqual(['aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa']);
    expect(findExtensionIds(dir, '/home/me/pluset/dist', false)).toEqual([]);
  });

  it('finds nothing without profiles', () => {
    expect(findExtensionIds(join(tmp(), 'missing'), '/x')).toEqual([]);
  });

  it('writes a host manifest for those extensions', () => {
    expect(hostManifest('/p/native-host.sh', ['a', 'b'])).toMatchObject({
      name: 'com.pluset.helper',
      path: '/p/native-host.sh',
      type: 'stdio',
      allowed_origins: ['chrome-extension://a/', 'chrome-extension://b/'],
    });
  });
});

describe('finding programs on each OS', () => {
  it('uses claude.exe on Windows', () => {
    const bin = tmp();
    writeFileSync(join(bin, 'claude.exe'), '');
    expect(findClaude({ PATH: bin }, tmp(), 'win32')).toEqual([join(bin, 'claude.exe')]);
  });

  it('runs an npm-installed Claude Code on Windows with Node, not its .cmd', () => {
    const npm = tmp();
    writeFileSync(join(npm, 'claude.cmd'), '');
    const cli = join(npm, 'node_modules', '@anthropic-ai', 'claude-code');
    mkdirSync(cli, { recursive: true });
    writeFileSync(join(cli, 'cli.js'), '');
    expect(findClaude({ PATH: '', APPDATA: join(npm, '..') }, tmp(), 'win32')).toEqual(['claude.exe']);
    expect(findClaude({ PATH: npm }, tmp(), 'win32')).toEqual([process.execPath, join(cli, 'cli.js')]);
  });

  it('looks for LibreOffice where its installers put it', () => {
    expect(officeCandidates('darwin', {}, '/Users/me')[0]).toBe('/Applications/LibreOffice.app/Contents/MacOS/soffice');
    expect(officeCandidates('win32', { ProgramFiles: 'C:\\Program Files' }, 'C:\\Users\\me')[0]).toMatch(/LibreOffice[\\/]program[\\/]soffice\.exe$/);
    expect(officeCandidates('linux', {}, '/home/me')).toEqual(['soffice', 'libreoffice']);
  });
});

describe('telling whether Claude Code is installed', () => {
  it('finds nothing when it isn’t there', () => {
    expect(locateClaude({ PATH: tmp() }, tmp(), 'linux')).toBeNull();
    expect(locateClaude({ PATH: tmp() }, tmp(), 'win32')).toBeNull();
    expect(findClaude({ PATH: tmp() }, tmp(), 'win32')).toEqual(['claude.exe']);
  });

  it('reports it in the helper’s health check', async () => {
    for (const installed of [true, false]) {
      const server = createHelper({ token: 't', hasClaude: () => installed, soffice: '/x/soffice' });
      await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
      const res = await fetch(`http://127.0.0.1:${server.address().port}/health`, { headers: { authorization: 'Bearer t' } });
      expect((await res.json()).claude).toBe(installed);
      server.close();
    }
  });
});
