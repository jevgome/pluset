// OneNote for the browser extension: the helper runs helper/onenote.ps1 (the same bridge Obsidian
// uses) in Windows PowerShell, which reaches the OneNote desktop app through its COM API. Works
// with the helper on Windows, or in WSL on a Windows computer. Read-only: lists the open
// notebooks and exports pages as PDF (OneNote draws the handwriting); never changes a notebook.

import { execFileSync, spawn } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { release } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), 'onenote.ps1');
const WSL_POWERSHELL = '/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe';

export class OneNoteError extends Error {
  constructor(message, kind = 'failed') {
    super(message);
    this.kind = kind;
  }
}

const inWsl = () => process.platform === 'linux' && (!!process.env.WSL_DISTRO_NAME || /microsoft/i.test(release()));

/** Windows PowerShell, where this helper can start it; null where it can't (no OneNote there either). */
export function findPowerShell() {
  if (process.platform === 'win32') return join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  if (inWsl() && existsSync(WSL_POWERSHELL)) return WSL_POWERSHELL;
  return null;
}

/** A PowerShell string literal (PowerShell takes curly single quotes for quotes too: each is doubled). */
export const psString = (s) => `'${String(s).replace(/['‘’‚‛]/g, (q) => q + q)}'`;

/** The script with its inputs set in front, for -EncodedCommand (UTF-16LE, base64). */
export function encodedScript(script, command, ids = []) {
  return Buffer.from(`$Command = ${psString(command)}\n$Ids = @(${ids.map(psString).join(', ')})\n$OutDir = ''\n${script}`, 'utf16le').toString('base64');
}

/** What OneNote's errors mean (the same words as obsidian/onenoteBridge.ts). */
export function explain(a) {
  const m = a?.message ?? '';
  if (a?.error === 'no_onenote') return new OneNoteError('Couldn’t start the OneNote app on this computer. Pluset reads notebooks from the OneNote desktop app (the one in Microsoft 365, or OneNote 2016): install it and open the class’s notebook in it.', 'no_onenote');
  if (/0x80042014/i.test(m)) return new OneNoteError('That page or section isn’t in OneNote any more.', 'missing');
  return new OneNoteError(`OneNote: ${m || 'something went wrong.'}`);
}

/** Runs the script: its one JSON answer. */
function run(exe, command, ids, { signal, timeoutMs = 120_000 } = {}) {
  const script = readFileSync(SCRIPT, 'utf8');
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new OneNoteError('Cancelled.', 'cancelled'));
    // From WSL, Windows programs refuse a Linux folder as their working folder.
    const child = spawn(exe, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encodedScript(script, command, ids)], {
      cwd: exe === WSL_POWERSHELL ? '/mnt/c' : undefined,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const out = [];
    let err = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new OneNoteError('OneNote took too long to answer. Is it showing a dialog? Close it and sync again.', 'timeout'));
    }, timeoutMs);
    const onAbort = () => {
      child.kill();
      reject(new OneNoteError('Cancelled.', 'cancelled'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    child.stdout.on('data', (d) => out.push(d));
    child.stderr.on('data', (d) => (err += d));
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(new OneNoteError(`Couldn’t run Windows PowerShell to reach OneNote: ${e.message}`));
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      try {
        resolve(JSON.parse(Buffer.concat(out).toString('utf8').trim()));
      } catch {
        reject(new OneNoteError(`OneNote didn’t answer as expected (exit code ${code}). ${err.trim().slice(0, 300)}`));
      }
    });
  });
}

/** A Windows path as this process opens it. */
const localPath = (p) => (inWsl() ? execFileSync('wslpath', ['-u', p], { encoding: 'utf8' }).trim() : p);

/** The OneNote bridge for the helper's routes (`run` injectable for tests). */
export function onenote({ powershell = findPowerShell, runScript = run, toLocal = localPath } = {}) {
  const exe = () => {
    const p = powershell();
    if (!p) throw new OneNoteError('OneNote can only be reached on Windows: the helper isn’t running on a Windows computer.', 'no_windows');
    return p;
  };
  return {
    available: () => !!powershell(),
    async list(signal) {
      const a = await runScript(exe(), 'list', [], { signal });
      if (a.error || !a.items) throw explain(a);
      return a.items;
    },
    async exportPage(id, signal) {
      const a = await runScript(exe(), 'export', [id], { signal, timeoutMs: 180_000 });
      const dir = a.dir ? toLocal(a.dir) : null;
      try {
        const file = a.files?.[0];
        if (a.error || !file) throw explain(a);
        return readFileSync(toLocal(file));
      } finally {
        if (dir) rmSync(dir, { recursive: true, force: true });
      }
    },
  };
}
