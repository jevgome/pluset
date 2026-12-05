// Converts PowerPoint files to PDF with LibreOffice (headless), so Pluset can show each
// slide as it looks in PowerPoint. Optional: without LibreOffice, slides are imported as text.

import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ClaudeError } from './claude.mjs';

/**
 * Where LibreOffice may be: on the PATH (Linux packages), or where its installer puts it on a
 * Mac or on Windows, which don't add it to the PATH.
 */
export function officeCandidates(platform = process.platform, env = process.env, home = homedir()) {
  if (platform === 'darwin') return ['/Applications/LibreOffice.app/Contents/MacOS/soffice', join(home, 'Applications', 'LibreOffice.app', 'Contents', 'MacOS', 'soffice'), 'soffice'];
  if (platform === 'win32') {
    const dirs = [env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA && join(env.LOCALAPPDATA, 'Programs')].filter(Boolean);
    return [...dirs.map((d) => join(d, 'LibreOffice', 'program', 'soffice.exe')), 'soffice.exe'];
  }
  return ['soffice', 'libreoffice'];
}

/** The LibreOffice command on this computer, or null if it isn't installed. */
export function findSoffice(candidates = officeCandidates()) {
  return candidates.reduce(
    (found, bin) =>
      found.then(
        (hit) =>
          hit ??
          // A full path just has to exist (on Windows, starting soffice.exe to ask its version can open a window).
          (isAbsolute(bin)
            ? Promise.resolve(existsSync(bin) ? bin : null)
            : new Promise((resolve) => {
                const child = spawn(bin, ['--version'], { stdio: 'ignore', windowsHide: true });
                child.on('error', () => resolve(null));
                child.on('close', (code) => resolve(code === 0 ? bin : null));
              })),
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

const FONT_FILE = /\.(ttf|ttc|otf)$/i;

/**
 * Copies the font files of `dirs` into `into` (one subfolder per folder), only those that are new
 * or changed, and drops copies whose original is gone. LibreOffice reads fonts many times per
 * conversion, and reading them from the Windows drive is slow from WSL (a deck took 30 s, not 5).
 * Returns the local folders and how many files were copied.
 */
export function copyFonts(dirs, into) {
  let copied = 0;
  const local = dirs.map((dir, i) => {
    const target = join(into, String(i));
    mkdirSync(target, { recursive: true });
    const names = new Set(list(dir).filter((n) => FONT_FILE.test(n)));
    for (const name of names) {
      try {
        const from = statSync(join(dir, name));
        const to = join(target, name);
        const have = existsSync(to) ? statSync(to) : null;
        if (have && have.size === from.size && Math.abs(have.mtimeMs - from.mtimeMs) < 2000) continue;
        copyFileSync(join(dir, name), to);
        utimesSync(to, from.atime, from.mtime);
        copied++;
      } catch {
        /* unreadable font: skip it */
      }
    }
    for (const name of list(target)) if (!names.has(name)) rmSync(join(target, name), { force: true });
    return target;
  });
  for (const name of list(into)) if (!/^\d+$/.test(name) || Number(name) >= dirs.length) rmSync(join(into, name), { recursive: true, force: true });
  return { local, copied };
}

/**
 * Lets LibreOffice use Windows' fonts (only for the helper's conversions; nothing else changes):
 * copies them into `base`/fonts (about 800 MB, the first time only), writes a fontconfig file for
 * them and builds its cache. Resolves to the environment for LibreOffice, or {} when there are no
 * Windows fonts to add.
 */
export async function prepareFonts({ dirs = windowsFontDirs(), base = join(homedir(), '.cache', 'pluset'), log = () => {} } = {}) {
  if (!dirs.length) return {};
  mkdirSync(base, { recursive: true });
  const fonts = join(base, 'fonts');
  if (!existsSync(fonts)) log('Copying your Windows fonts for drawing slides (first time only, about a minute)…');
  const { local, copied } = copyFonts(dirs, fonts);
  const file = join(base, 'fonts.conf');
  writeFileSync(file, fontConfig(local, join(base, 'fontconfig')));
  const env = { ...process.env, FONTCONFIG_FILE: file };
  await new Promise((resolve) => {
    const child = spawn('fc-cache', [], { env, stdio: 'ignore' });
    child.on('error', resolve); // no fc-cache: LibreOffice builds the cache itself
    child.on('close', resolve);
  });
  log(`Slides use your Windows fonts${copied ? ` (${copied} font file${copied === 1 ? '' : 's'} copied)` : ''}.`);
  return env;
}

/**
 * Converts one .pptx (bytes) to PDF bytes, in an empty temporary directory. LibreOffice runs with
 * a profile of its own (`profile`, or a new one), so it never touches (or waits on) a LibreOffice
 * the user has open. Conversions with the same profile must run one at a time.
 */
export async function convertToPdf({ bin, bytes, env, profile, signal, timeoutMs = 3 * 60_000 }) {
  if (!profile) return convertOnce({ bin, bytes, env, signal, timeoutMs });
  try {
    return await convertOnce({ bin, bytes, env, profile, signal, timeoutMs });
  } catch (e) {
    if (e.kind === 'cancelled' || e.kind === 'not_found') throw e;
    // A kept profile can be left broken (e.g. by a cancelled run): start it over and try once more.
    rmSync(profile, { recursive: true, force: true });
    return convertOnce({ bin, bytes, env, profile, signal, timeoutMs });
  }
}

/**
 * One conversion. `profile`: the LibreOffice profile folder to use (kept between conversions,
 * which skips LibreOffice's first-start setup); default: a new one, removed after.
 */
function convertOnce({ bin, bytes, env, profile, signal, timeoutMs }) {
  return new Promise((resolve, reject) => {
    const dir = mkdtempSync(join(tmpdir(), 'pluset-slides-'));
    const input = join(dir, 'slides.pptx');
    writeFileSync(input, bytes);
    const args = ['--headless', '--norestore', `-env:UserInstallation=${pathToFileURL(profile ?? join(dir, 'profile')).href}`, '--convert-to', 'pdf', '--outdir', dir, input];
    const child = spawn(bin, args, { cwd: dir, env, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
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
