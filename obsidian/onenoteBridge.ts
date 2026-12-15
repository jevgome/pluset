// Reaches the OneNote desktop app from Obsidian on Windows: runs helper/onenote.ps1 in
// Windows PowerShell, which talks to OneNote through its COM API. Pages are exported as PDF
// files in a temporary folder, read, and deleted. Node's modules load only when first needed
// (never on a phone).

import { Platform } from 'obsidian';
import { OneNoteError, type OneNoteBridge, type OneNoteItem } from '../src/sources/onenote';
import script from '../helper/onenote.ps1?raw';

declare const require: (id: string) => unknown;
type Node = {
  cp: typeof import('node:child_process');
  fs: typeof import('node:fs');
  os: typeof import('node:os');
  path: typeof import('node:path');
};
let nodeModules: Node | null = null;
function node(): Node {
  nodeModules ??= {
    cp: require('node:child_process') as Node['cp'],
    fs: require('node:fs') as Node['fs'],
    os: require('node:os') as Node['os'],
    path: require('node:path') as Node['path'],
  };
  return nodeModules;
}

/** A PowerShell string literal (PowerShell takes curly single quotes for quotes too: each is doubled). */
export const psString = (s: string) => `'${s.replace(/['‘’‚‛]/g, (q) => q + q)}'`;

/** The script with its inputs set in front, encoded for -EncodedCommand (UTF-16LE, base64). */
export function encodedScript(command: 'list' | 'export', ids: string[] = [], outDir = ''): string {
  const full = `$Command = ${psString(command)}\n$Ids = @(${ids.map(psString).join(', ')})\n$OutDir = ${psString(outDir)}\n${script}`;
  const bytes = new Uint8Array(full.length * 2);
  for (let i = 0; i < full.length; i++) {
    const code = full.charCodeAt(i);
    bytes[i * 2] = code & 0xff;
    bytes[i * 2 + 1] = code >> 8;
  }
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

type Answer = { items?: OneNoteItem[]; files?: string[]; error?: string; message?: string };

/** What OneNote's errors mean, by their code (from its COM API). */
export function explain(a: Answer): string {
  const m = a.message ?? '';
  if (a.error === 'no_onenote') return 'Couldn’t start the OneNote app on this computer. Pluset reads notebooks from the OneNote desktop app (the one in Microsoft 365, or OneNote 2016): install it and open the class’s notebook in it.';
  if (/0x80042014/i.test(m)) return 'That page or section isn’t in OneNote any more.';
  return `OneNote: ${m || 'something went wrong.'}`;
}

function run(command: 'list' | 'export', ids: string[], outDir: string, signal?: AbortSignal, timeoutMs = 120_000): Promise<Answer> {
  const { cp, path } = node();
  const exe = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new DOMException('Cancelled', 'AbortError'));
    const child = cp.spawn(exe, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encodedScript(command, ids, outDir)], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const out: Buffer[] = [];
    let err = '';
    const stop = () => child.kill();
    const timer = setTimeout(() => {
      stop();
      reject(new OneNoteError('OneNote took too long to answer. Is it showing a dialog? Close it and sync again.'));
    }, timeoutMs);
    const onAbort = () => {
      stop();
      reject(new DOMException('Cancelled', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    child.stdout!.on('data', (d: Buffer) => out.push(d));
    child.stderr!.on('data', (d: Buffer) => (err += d.toString()));
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(new OneNoteError(`Couldn’t run Windows PowerShell to reach OneNote: ${e.message}`));
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      const text = Buffer.concat(out).toString('utf8').trim();
      try {
        resolve(JSON.parse(text) as Answer);
      } catch {
        reject(new OneNoteError(`OneNote didn’t answer as expected (exit code ${code}). ${err.trim().slice(0, 300)}`));
      }
    });
  });
}

/** The bridge, in Obsidian on Windows; null elsewhere (no OneNote app to reach). */
export function onenoteBridge(): OneNoteBridge | null {
  if (!Platform.isDesktopApp || !Platform.isWin) return null;
  return {
    async list(signal) {
      const a = await run('list', [], '', signal);
      if (a.error || !a.items) throw new OneNoteError(explain(a));
      return a.items;
    },
    async exportPage(id, signal) {
      const { fs, os, path } = node();
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pluset-onenote-'));
      try {
        const a = await run('export', [id], dir, signal, 180_000);
        const file = a.files?.[0];
        if (a.error || !file) throw new OneNoteError(explain(a));
        return new Uint8Array(fs.readFileSync(file));
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  };
}
