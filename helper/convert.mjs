// Converts PowerPoint files to PDF with LibreOffice (headless), so Pluset can show each
// slide as it looks in PowerPoint. Optional: without LibreOffice, slides are imported as text.

import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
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

/* ---------- Fonts ---------- */

const list = (dir) => {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
};

/**
 * Windows' fonts, seen from WSL: the system fonts, each user's installed fonts, and the fonts
 * Office downloads (Aptos, its default since 2023, is one). Without them LibreOffice draws slides
 * with wider stand-in fonts, and their text wraps and overlaps. Empty outside WSL.
 */
export function windowsFontDirs(root = '/mnt/c') {
  const dirs = [join(root, 'Windows', 'Fonts')];
  for (const user of list(join(root, 'Users'))) {
    const local = join(root, 'Users', user, 'AppData', 'Local', 'Microsoft');
    dirs.push(join(local, 'Windows', 'Fonts'));
    for (const n of list(join(local, 'FontCache'))) dirs.push(join(local, 'FontCache', n, 'CloudFonts'));
  }
  return dirs.filter((d) => existsSync(d));
}

const xml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** A fontconfig file: the system's fonts plus `dirs`, cached in `cacheDir`. */
export function fontConfig(dirs, cacheDir) {
  return [
    '<?xml version="1.0"?>',
    '<!DOCTYPE fontconfig SYSTEM "fonts.dtd">',
    '<fontconfig>',
    '  <include ignore_missing="yes">/etc/fonts/fonts.conf</include>',
    ...dirs.map((d) => `  <dir>${xml(d)}</dir>`),
    `  <cachedir>${xml(cacheDir)}</cachedir>`,
    '</fontconfig>',
    '',
  ].join('\n');
}

/**
 * Lets LibreOffice use Windows' fonts (only for the helper's conversions; nothing else changes):
 * writes a fontconfig file and builds its cache (slow the first time, about 20 s). Resolves to
 * the environment for LibreOffice, or {} when there are no Windows fonts to add.
 */
export function prepareFonts({ dirs = windowsFontDirs(), base = join(homedir(), '.cache', 'pluset'), log = () => {} } = {}) {
  if (!dirs.length) return Promise.resolve({});
  mkdirSync(base, { recursive: true });
  const file = join(base, 'fonts.conf');
  writeFileSync(file, fontConfig(dirs, join(base, 'fontconfig')));
  const env = { ...process.env, FONTCONFIG_FILE: file };
  return new Promise((resolve) => {
    const child = spawn('fc-cache', [], { env, stdio: 'ignore' });
    child.on('error', () => resolve(env)); // no fc-cache: LibreOffice builds the cache itself
    child.on('close', () => {
      log(`Slides use your Windows fonts (${dirs.length} font folder${dirs.length === 1 ? '' : 's'}).`);
      resolve(env);
    });
  });
}

/**
 * Converts one .pptx (bytes) to PDF bytes. Runs in an empty temporary directory with its own
 * LibreOffice profile, so it never touches (or waits on) a LibreOffice the user has open.
 */
export function convertToPdf({ bin, bytes, env, signal, timeoutMs = 3 * 60_000 }) {
  return new Promise((resolve, reject) => {
    const dir = mkdtempSync(join(tmpdir(), 'pluset-slides-'));
    const input = join(dir, 'slides.pptx');
    writeFileSync(input, bytes);
    const args = ['--headless', '--norestore', `-env:UserInstallation=${pathToFileURL(join(dir, 'profile')).href}`, '--convert-to', 'pdf', '--outdir', dir, input];
    const child = spawn(bin, args, { cwd: dir, env, stdio: ['ignore', 'ignore', 'pipe'] });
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
