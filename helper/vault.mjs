// Pluset's data folder in your Obsidian vault: <vault>/Pluset/. The extension reads and writes
// it through the helper (the browser can't write files on its own), and the Obsidian plugin
// reads it directly. Everything the helper touches is inside that one folder.
//
// The vault's path is set once (from Pluset's settings) and kept in ~/.config/pluset/vault.json.
// A Windows path (C:\Users\...\Vault) works when the helper runs in WSL: it's translated to /mnt/c/...

import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdir, readdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { release } from 'node:os';
import { dirname, isAbsolute, join, sep } from 'node:path';

/** The folder inside the vault that holds Pluset's data. Visible, so sync tools don't skip it. */
export const DATA_DIR = 'Pluset';

export class VaultError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const inWsl = () => process.platform === 'linux' && (!!process.env.WSL_DISTRO_NAME || /microsoft/i.test(release()));

/** A path as typed (Windows or Linux) → a path this process can open. */
export function localPath(typed, { wsl = inWsl(), wslpath = (p) => execFileSync('wslpath', ['-u', p], { encoding: 'utf8' }).trim() } = {}) {
  const p = String(typed ?? '').trim().replace(/^"(.*)"$/, '$1');
  if (!p) throw new VaultError(400, 'No folder given.');
  const windowsStyle = /^[A-Za-z]:[\\/]/.test(p) || p.startsWith('\\\\');
  if (windowsStyle) {
    if (!wsl) {
      if (process.platform === 'win32') return p;
      throw new VaultError(400, 'That’s a Windows path, but the helper isn’t running on Windows or in WSL.');
    }
    try {
      return wslpath(p);
    } catch {
      throw new VaultError(400, `Couldn’t find "${p}" from WSL.`);
    }
  }
  if (!isAbsolute(p)) throw new VaultError(400, 'Give the vault’s full path.');
  return p;
}

export function loadVaultConfig(file) {
  try {
    const c = JSON.parse(readFileSync(file, 'utf8'));
    return typeof c?.path === 'string' && typeof c?.local === 'string' ? c : null;
  } catch {
    return null;
  }
}

/**
 * Checks `typed` is an Obsidian vault (has a .obsidian folder) and remembers it in `file`.
 * Returns the saved config: { path (as typed), local (as opened here) }.
 */
export async function setVault(file, typed, opts) {
  const local = localPath(typed, opts);
  const isDir = (p) => stat(p).then((s) => s.isDirectory(), () => false);
  if (!(await isDir(local))) throw new VaultError(400, `There’s no folder at "${typed}".`);
  if (!(await isDir(join(local, '.obsidian')))) throw new VaultError(400, 'That folder isn’t an Obsidian vault (it has no .obsidian folder). Pick the vault’s top folder.');
  const config = { path: String(typed).trim().replace(/^"(.*)"$/, '$1'), local };
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  return config;
}

/**
 * A path inside the data folder, from a relative path like "classes/c-1/units/8.5.json".
 * Refuses anything that could reach outside it, and dot-files (the helper's own temporary files).
 */
export function dataPath(root, rel) {
  const parts = String(rel ?? '').split('/');
  if (rel === '') return root;
  for (const part of parts) {
    if (!part || part === '.' || part === '..' || part.startsWith('.') || /[\\\0:]/.test(part)) throw new VaultError(400, `Not a valid path: "${rel}".`);
  }
  return join(root, ...parts);
}

/** Resolves symlinks and makes sure the result is still inside the data folder. */
async function inside(root, path) {
  const realRoot = await realpath(root);
  let real;
  try {
    real = await realpath(path);
  } catch (e) {
    if (e?.code !== 'ENOENT') throw e;
    // Doesn't exist (yet): check the nearest folder above it that does.
    let up = dirname(path);
    for (;;) {
      try {
        real = join(await realpath(up), path.slice(up.length));
        break;
      } catch (e2) {
        if (e2?.code !== 'ENOENT' || dirname(up) === up) throw e2;
        up = dirname(up);
      }
    }
  }
  if (real !== realRoot && !real.startsWith(realRoot + sep)) throw new VaultError(400, 'That path leads outside Pluset’s folder.');
  return real;
}

/** File operations on <vault>/Pluset/. `vault` is the vault's local path. */
export function vaultFiles(vault) {
  const root = join(vault, DATA_DIR);
  const ready = mkdir(root, { recursive: true });
  const at = async (rel) => {
    await ready;
    return inside(root, dataPath(root, rel));
  };

  return {
    root,
    /** A file's bytes, or null if there's none. */
    async read(rel) {
      try {
        return await readFile(await at(rel));
      } catch (e) {
        if (e?.code === 'ENOENT' || e?.code === 'EISDIR') return null;
        throw e;
      }
    },
    /** Writes a whole file (folders made as needed). Written to a temporary file first, so sync tools never see half a file. */
    async write(rel, bytes) {
      if (!rel) throw new VaultError(400, 'No file name.');
      const path = await at(rel);
      await mkdir(dirname(path), { recursive: true });
      const tmp = join(dirname(path), `.${randomBytes(6).toString('hex')}.tmp`);
      await writeFile(tmp, bytes);
      try {
        await rename(tmp, path);
      } catch (e) {
        await rm(tmp, { force: true });
        throw e;
      }
    },
    /** Removes a file or a folder with everything in it. Missing is fine. */
    async remove(rel) {
      if (!rel) throw new VaultError(400, 'Won’t remove all of Pluset’s data at once.');
      await rm(await at(rel), { recursive: true, force: true });
    },
    /** What's in a folder: [{ name, dir }], sorted; [] if it doesn't exist. Skips dot-files. */
    async list(rel) {
      try {
        const entries = await readdir(await at(rel), { withFileTypes: true });
        return entries
          .filter((e) => !e.name.startsWith('.') && (e.isFile() || e.isDirectory()))
          .map((e) => ({ name: e.name, dir: e.isDirectory() }))
          .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
      } catch (e) {
        if (e?.code === 'ENOENT' || e?.code === 'ENOTDIR') return [];
        throw e;
      }
    },
    /** Every .json file in a folder, parsed: [{ name, data }]. Files that don't parse are left out. */
    async readJsonDir(rel) {
      const out = [];
      for (const e of await this.list(rel)) {
        if (e.dir || !e.name.endsWith('.json')) continue;
        const bytes = await this.read(rel ? `${rel}/${e.name}` : e.name);
        if (!bytes) continue;
        try {
          out.push({ name: e.name, data: JSON.parse(bytes.toString('utf8')) });
        } catch {
          /* half-synced or hand-edited: skip it */
        }
      }
      return out;
    },
  };
}
