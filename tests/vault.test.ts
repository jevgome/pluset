import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { memoryStore, readJson, writeJson } from '../src/core/dataStore';
import { helperStore, VaultError } from '../src/core/helperStore';
import { decodeName, encodeName, paths, unitFromFile } from '../src/core/layout';
// @ts-expect-error plain JS module without types
import { createHelper } from '../helper/server.mjs';
// @ts-expect-error plain JS module without types
import { dataPath, localPath, setVault, vaultFiles } from '../helper/vault.mjs';

const tmp = () => mkdtempSync(join(tmpdir(), 'pluset-vault-'));

function makeVault() {
  const vault = tmp();
  mkdirSync(join(vault, '.obsidian'));
  return vault;
}

describe('file names', () => {
  it('round-trips labels', () => {
    for (const label of ['8.5', 'Lecture 4.pdf', 'Pumps: part 1/2', 'Ünïcode ✓', '.hidden', 'trailing.', 'trailing ', 'CON', 'con.txt', '100%', 'a?b*c"d<e>f|g\\h'])
      expect(decodeName(encodeName(label))).toBe(label);
  });

  it('makes names every system accepts', () => {
    for (const label of ['Pumps: part 1/2', '.hidden', 'trailing.', 'trailing ', 'CON', 'lpt1.md', 'a?b*c"d<e>f|g\\h']) {
      const name = encodeName(label);
      expect(name).not.toMatch(/[<>:"/\\|?*\x00-\x1f]/);
      expect(name).not.toMatch(/^\./);
      expect(name).not.toMatch(/[. ]$/);
      expect(name).not.toMatch(/^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|$)/i);
    }
    expect(encodeName('8.5')).toBe('8.5');
    expect(encodeName('Lecture 4.pdf')).toBe('Lecture 4.pdf');
    expect(() => encodeName('')).toThrow();
  });

  it('keeps unit "x.meta" apart from unit "x"', () => {
    expect(paths.unitContent('c', 'x.meta')).not.toBe(paths.unitMeta('c', 'x'));
    const content = paths.unitContent('c', 'x.meta').split('/').pop()!;
    expect(unitFromFile(content)).toEqual({ unit: 'x.meta', meta: false });
    expect(unitFromFile(paths.unitMeta('c', 'x').split('/').pop()!)).toEqual({ unit: 'x', meta: true });
  });
});

describe('memory store', () => {
  it('reads, writes, lists and removes', async () => {
    const s = memoryStore();
    await writeJson(s, 'classes/a/class.json', { name: 'A' });
    await writeJson(s, 'classes/a/units/1.json', { n: 1 });
    await s.write('classes/a/units/bad.json', '{not json');
    expect(await readJson(s, 'classes/a/class.json')).toEqual({ name: 'A' });
    expect(await s.list('classes/a')).toEqual([{ name: 'class.json', dir: false }, { name: 'units', dir: true }]);
    expect(await s.readJsonDir('classes/a/units')).toEqual([{ name: '1.json', data: { n: 1 } }]);
    await s.remove('classes/a/units');
    expect(await s.list('classes/a')).toEqual([{ name: 'class.json', dir: false }]);
    expect(await readJson(s, 'missing.json')).toBeNull();
  });
});

describe('helper vault folder', () => {
  it('translates Windows paths only in WSL', () => {
    const wslpath = (p: string) => `/mnt/c/${p.slice(3).replaceAll('\\', '/')}`;
    expect(localPath('C:\\Users\\me\\Vault', { wsl: true, wslpath })).toBe('/mnt/c/Users/me/Vault');
    expect(localPath('"C:\\Users\\me\\Vault"', { wsl: true, wslpath })).toBe('/mnt/c/Users/me/Vault');
    expect(localPath('/home/me/Vault', { wsl: true, wslpath })).toBe('/home/me/Vault');
    expect(() => localPath('Vault', { wsl: false })).toThrow(/full path/);
    if (process.platform !== 'win32') expect(() => localPath('C:\\Vault', { wsl: false })).toThrow(/Windows path/);
  });

  it('only accepts an Obsidian vault', async () => {
    const config = join(tmp(), 'vault.json');
    const plain = tmp();
    await expect(setVault(config, plain, { wsl: false })).rejects.toThrow(/isn’t an Obsidian vault/);
    await expect(setVault(config, join(plain, 'nope'), { wsl: false })).rejects.toThrow(/no folder/);
    const vault = makeVault();
    expect(await setVault(config, vault, { wsl: false })).toEqual({ path: vault, local: vault });
    expect(JSON.parse(readFileSync(config, 'utf8'))).toEqual({ path: vault, local: vault });
  });

  it('refuses paths that leave the data folder', () => {
    for (const bad of ['../x', 'a/../../x', '/etc/passwd', 'a//b', 'a/./b', '.obsidian/app.json', 'a/.tmp', 'C:x', 'a\\b'])
      expect(() => dataPath('/v/Pluset', bad), bad).toThrow();
    expect(dataPath('/v/Pluset', 'classes/a/units/8.5.json')).toBe('/v/Pluset/classes/a/units/8.5.json');
  });

  it('refuses symlinks out of the data folder', async () => {
    const vault = makeVault();
    const outside = tmp();
    writeFileSync(join(outside, 'secret.txt'), 'secret');
    const files = vaultFiles(vault);
    await files.write('x.json', '{}');
    symlinkSync(outside, join(vault, 'Pluset', 'link'));
    await expect(files.read('link/secret.txt')).rejects.toThrow(/outside/);
    await expect(files.write('link/new.txt', Buffer.from('x'))).rejects.toThrow(/outside/);
    expect(readdirSync(outside)).toEqual(['secret.txt']);
  });

  it('writes whole files, leaving no temporary files behind', async () => {
    const vault = makeVault();
    const files = vaultFiles(vault);
    await files.write('classes/a/units/8.5.json', Buffer.from('{"a":1}'));
    expect(readFileSync(join(vault, 'Pluset', 'classes', 'a', 'units', '8.5.json'), 'utf8')).toBe('{"a":1}');
    expect(readdirSync(join(vault, 'Pluset', 'classes', 'a', 'units'))).toEqual(['8.5.json']);
    expect(await files.list('classes/a')).toEqual([{ name: 'units', dir: true }]);
    expect(await files.list('nothing/here')).toEqual([]);
    expect(await files.read('nothing.json')).toBeNull();
    await expect(files.remove('')).rejects.toThrow();
  });
});

describe('helper vault routes, through the extension’s store', () => {
  const token = 'vault-test-token';
  let server: ReturnType<typeof createHelper>;
  let base = '';
  let config = '';
  let vault = '';
  const store = () => helperStore(async () => ({ url: base, token }));

  beforeAll(async () => {
    config = join(tmp(), 'vault.json');
    vault = makeVault();
    server = createHelper({ token, vaultConfigFile: config, vaultOptions: { wsl: false }, hasClaude: () => false, soffice: '/none' });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => {
    server.close();
    rmSync(vault, { recursive: true, force: true });
  });

  it('says when the vault isn’t set, then works once it is', async () => {
    const s = store();
    expect(await s.getVaultPath()).toBeNull();
    const err = await s.read('x.json').catch((e) => e);
    expect(err).toBeInstanceOf(VaultError);
    expect(err.kind).toBe('no_vault');
    await expect(s.setVaultPath(tmp())).rejects.toThrow(/isn’t an Obsidian vault/);
    expect(await s.setVaultPath(vault)).toBe(vault);
    expect(await s.getVaultPath()).toBe(vault);
  });

  it('reads, writes, lists and removes files in <vault>/Pluset', async () => {
    const s = store();
    const unit = paths.unitContent('c-1', 'Pumps: part 1/2');
    await writeJson(s, unit, { title: 'Pumps' });
    await s.write(paths.asset('c-1', 'a.png'), new Uint8Array([137, 80, 78, 71]));
    expect(await readJson(s, unit)).toEqual({ title: 'Pumps' });
    expect([...(await s.read(paths.asset('c-1', 'a.png')))!]).toEqual([137, 80, 78, 71]);
    expect(await s.read('classes/c-1/units/missing.json')).toBeNull();
    expect(await s.list(paths.classDir('c-1'))).toEqual([{ name: 'assets', dir: true }, { name: 'units', dir: true }]);
    expect(await s.readJsonDir(paths.unitsDir('c-1'))).toEqual([{ name: unit.split('/').pop(), data: { title: 'Pumps' } }]);
    expect(readdirSync(join(vault, 'Pluset', 'classes', 'c-1', 'units'))).toEqual(['Pumps%3A part 1%2F2.json']);
    await s.remove(paths.classDir('c-1'));
    expect(await s.list('classes')).toEqual([]);
  });

  it('refuses escapes and other origins', async () => {
    await expect(store().read('../outside.txt')).rejects.toThrow(/Not a valid path/);
    const res = await fetch(`${base}/v1/list/`, { headers: { authorization: `Bearer ${token}`, origin: 'https://example.com' } });
    expect(res.status).toBe(403);
    expect((await fetch(`${base}/v1/list/`)).status).toBe(401);
  });

  it('tells an out-of-date helper from a missing file', async () => {
    const old = helperStore(async () => ({ url: base, token }), async () => new Response(JSON.stringify({ error: 'Not found.' }), { status: 404 }));
    await expect(old.read('x.json')).rejects.toMatchObject({ kind: 'helper' });
    await expect(old.list('')).rejects.toMatchObject({ kind: 'helper' });
  });
});
