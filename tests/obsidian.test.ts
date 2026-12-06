import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DataAdapter } from 'obsidian';
import { readJson, writeJson } from '../src/core/dataStore';
import { scopeCss, topLevelRules } from '../vite.obsidian.config';

// The obsidian package has types only; the app provides it at run time.
vi.mock('obsidian', () => ({ normalizePath: (p: string) => p.replace(/\/+/g, '/').replace(/^\/|\/$/g, '') }));
const { adapterStore } = await import('../obsidian/vaultStore');

/** Obsidian's file adapter, in memory: files and folders by full path. */
function fakeAdapter() {
  const files = new Map<string, Uint8Array>();
  const folders = new Set<string>();
  const parentsOf = (p: string) => p.split('/').slice(0, -1).map((_, i, a) => a.slice(0, i + 1).join('/'));
  const adapter = {
    files,
    folders,
    async exists(p: string) {
      return files.has(p) || folders.has(p);
    },
    async stat(p: string) {
      return files.has(p) ? { type: 'file' } : folders.has(p) ? { type: 'folder' } : null;
    },
    async list(p: string) {
      const child = (k: string) => k.startsWith(`${p}/`) && !k.slice(p.length + 1).includes('/');
      return { files: [...files.keys()].filter(child), folders: [...folders].filter(child) };
    },
    async readBinary(p: string) {
      const b = files.get(p);
      if (!b) throw new Error(`ENOENT: ${p}`);
      return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
    },
    async writeBinary(p: string, data: ArrayBuffer) {
      if (!parentsOf(p).every((f) => folders.has(f))) throw new Error(`ENOENT: no folder for ${p}`);
      files.set(p, new Uint8Array(data));
    },
    async mkdir(p: string) {
      for (const f of [...parentsOf(p), p]) folders.add(f);
    },
    async remove(p: string) {
      files.delete(p);
    },
    async rmdir(p: string) {
      for (const k of [...files.keys()]) if (k.startsWith(`${p}/`)) files.delete(k);
      for (const k of [...folders]) if (k === p || k.startsWith(`${p}/`)) folders.delete(k);
    },
  };
  return adapter;
}

describe('the plugin’s vault store', () => {
  let adapter: ReturnType<typeof fakeAdapter>;
  let store: ReturnType<typeof adapterStore>;
  beforeEach(() => {
    adapter = fakeAdapter();
    store = adapterStore(adapter as unknown as DataAdapter);
  });

  it('keeps everything under Pluset/, making folders as needed', async () => {
    await writeJson(store, 'classes/c1/units/8.5.json', { unit: '8.5' });
    expect([...adapter.files.keys()]).toEqual(['Pluset/classes/c1/units/8.5.json']);
    expect(await readJson(store, 'classes/c1/units/8.5.json')).toEqual({ unit: '8.5' });
    expect(await store.read('classes/c1/units/missing.json')).toBeNull();
  });

  it('lists folders and reads every JSON file in one', async () => {
    await writeJson(store, 'classes/c1/units/a.json', { n: 1 });
    await writeJson(store, 'classes/c1/units/b.json', { n: 2 });
    await store.write('classes/c1/units/c.json', '{half');
    await store.write('classes/c1/units/.hidden.json', '{}');
    await store.write('classes/c1/class.json', '{}');
    expect(await store.list('classes/c1')).toEqual([{ name: 'units', dir: true }, { name: 'class.json', dir: false }].sort((a, b) => (a.name < b.name ? -1 : 1)));
    expect(await store.readJsonDir('classes/c1/units')).toEqual([{ name: 'a.json', data: { n: 1 } }, { name: 'b.json', data: { n: 2 } }]);
    expect(await store.list('nothing')).toEqual([]);
  });

  it('removes files and folders', async () => {
    await writeJson(store, 'classes/c1/units/a.json', {});
    await writeJson(store, 'classes/c1/progress.json', {});
    await store.remove('classes/c1/progress.json');
    await store.remove('classes/c1/missing.json');
    expect([...adapter.files.keys()]).toEqual(['Pluset/classes/c1/units/a.json']);
    await store.remove('classes/c1');
    expect(adapter.files.size).toBe(0);
    await expect(store.remove('')).rejects.toThrow();
  });
});

describe('the plugin’s stylesheet', () => {
  it('splits CSS into top-level rules', () => {
    expect(topLevelRules('a{b:c}@media (x){d{e:f}}@charset "x";g{h:i}')).toEqual(['a{b:c}', '@media (x){d{e:f}}', '@charset "x";', 'g{h:i}']);
  });

  it('scopes rules to the view, keeping fonts and animations global and only woff2 fonts', () => {
    const css =
      '@font-face{font-family:K;src:url(data:font/woff2;base64,AAA) format("woff2"),url(data:font/woff;base64,BBB) format("woff"),url(data:font/ttf;base64,CCC) format("truetype")}' +
      'body{margin:0}button{color:red}@keyframes spin{to{transform:rotate(1turn)}}@media (prefers-color-scheme:dark){:root{--bg:#000}}';
    const out = scopeCss(css, '.pluset-view{--bg:var(--background-primary)}');
    expect(out).toContain('@font-face{font-family:K;src:url(data:font/woff2;base64,AAA) format("woff2")}');
    expect(out).not.toContain('BBB');
    expect(out).not.toContain('CCC');
    expect(out.indexOf('@keyframes spin')).toBeLessThan(out.indexOf('.pluset-view {'));
    expect(out).toMatch(/\.pluset-view \{\nbody\{margin:0\}\nbutton\{color:red\}\n@media \(prefers-color-scheme:dark\)\{:root\{--bg:#000\}\}\n\}/);
    expect(out.endsWith('.pluset-view{--bg:var(--background-primary)}')).toBe(true);
  });
});
