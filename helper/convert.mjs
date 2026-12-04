// Converts PowerPoint files to PDF with LibreOffice (headless), so Pluset can show each
// slide as it looks in PowerPoint. Optional: without LibreOffice, slides are imported as text.

import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ClaudeError } from './claude.mjs';

const CANDIDATES = ['soffice', 'libreoffice'];

/** The LibreOffice command on this computer, or null if it isn't installed. */
export function findSoffice(candidates = CANDIDATES) {
  return candidates.reduce(
    (found, bin) =>
      found.then(
        (hit) =>
          hit ??
          new Promise((resolve) => {
            const child = spawn(bin, ['--version'], { stdio: 'ignore' });
            child.on('error', () => resolve(null));
            child.on('close', (code) => resolve(code === 0 ? bin : null));
          }),
      ),
    Promise.resolve(null),
  );
}

/**
 * Converts one .pptx (bytes) to PDF bytes. Runs in an empty temporary directory with its own
 * LibreOffice profile, so it never touches (or waits on) a LibreOffice the user has open.
 */
export function convertToPdf({ bin, bytes, signal, timeoutMs = 3 * 60_000 }) {
  return new Promise((resolve, reject) => {
    const dir = mkdtempSync(join(tmpdir(), 'pluset-slides-'));
    const input = join(dir, 'slides.pptx');
    writeFileSync(input, bytes);
    const args = ['--headless', '--norestore', `-env:UserInstallation=${pathToFileURL(join(dir, 'profile')).href}`, '--convert-to', 'pdf', '--outdir', dir, input];
    const child = spawn(bin, args, { cwd: dir, stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    let settled = false;
    const finish = (fn) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      try {
        fn();
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    };
    const onAbort = () => {
      child.kill('SIGKILL');
      finish(() => reject(new ClaudeError('cancelled', 'Cancelled.')));
    };
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      finish(() => reject(new ClaudeError('timeout', `LibreOffice took longer than ${Math.round(timeoutMs / 60000)} minutes.`)));
    }, timeoutMs);
    signal?.addEventListener('abort', onAbort);
    child.stderr.on('data', (d) => (stderr += d));
    child.on('error', (e) => finish(() => reject(new ClaudeError('not_found', e.message))));
    child.on('close', (code) =>
      finish(() => {
        let pdf;
        try {
          pdf = readFileSync(join(dir, 'slides.pdf'));
        } catch {
          return reject(new ClaudeError('other', `LibreOffice couldn’t convert the slides (exit code ${code}). ${stderr.trim().slice(0, 300)}`));
        }
        resolve(pdf);
      }),
    );
  });
}
