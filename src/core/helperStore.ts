// The extension's DataStore: Pluset's folder in the Obsidian vault, read and written through the
// helper (helper/vault.mjs), since the browser can't write files there itself.

import type { DataStore, DirEntry } from './dataStore';
import { toBytes } from './dataStore';

export interface HelperAccess {
  url: string;
  token: string;
}

export class VaultError extends Error {
  constructor(
    message: string,
    /** no_vault: the vault's path isn't set yet; helper: the helper couldn't be reached or is too old. */
    readonly kind: 'no_vault' | 'helper' | 'other' = 'other',
  ) {
    super(message);
  }
}

/** A data-folder path for a URL. Checked here too: URLs drop "." and ".." before the helper could refuse them. */
function encodePath(path: string): string {
  if (path === '') return '';
  const parts = path.split('/');
  if (parts.some((p) => !p || p === '.' || p === '..')) throw new VaultError(`Not a valid path: "${path}".`);
  return parts.map(encodeURIComponent).join('/');
}

/**
 * A DataStore going through the helper. `access` finds the helper (helperLink.ts's
 * nativeHelper/helperAccess in the extension); `fetchFn` is for tests.
 */
export function helperStore(access: () => Promise<HelperAccess>, fetchFn: typeof fetch = (...a) => fetch(...a)): DataStore & {
  getVaultPath(): Promise<string | null>;
  setVaultPath(path: string): Promise<string>;
} {
  const outdated = () => new VaultError('The Pluset helper is out of date. Reload Pluset at chrome://extensions to restart it.', 'helper');

  /** The helper's answer; null when the file asked for doesn't exist. */
  async function call(method: string, route: string, body?: BodyInit): Promise<Response | null> {
    let at: HelperAccess;
    try {
      at = await access();
    } catch (e) {
      throw new VaultError(e instanceof Error ? e.message : String(e), 'helper');
    }
    let res: Response;
    try {
      res = await fetchFn(`${at.url}${route}`, { method, headers: { authorization: `Bearer ${at.token}` }, body });
    } catch (e) {
      throw new VaultError(`Couldn’t reach the Pluset helper (${e instanceof Error ? e.message : String(e)}).`, 'helper');
    }
    if (res.ok) return res;
    const err = (await res.json().catch(() => ({}))) as { error?: string; kind?: string };
    if (err.kind === 'missing') return null;
    // A helper from before version 8 has no vault routes.
    if (res.status === 404) throw outdated();
    throw new VaultError(err.error ?? `The helper answered ${res.status}.`, err.kind === 'no_vault' ? 'no_vault' : 'other');
  }

  const json = async <T>(res: Response | null): Promise<T> => {
    if (!res) throw outdated();
    return (await res.json()) as T;
  };

  return {
    async read(path) {
      const res = await call('GET', `/v1/files/${encodePath(path)}`);
      if (!res) return null;
      return new Uint8Array(await res.arrayBuffer());
    },
    async write(path, data) {
      await json(await call('PUT', `/v1/files/${encodePath(path)}`, toBytes(data) as Uint8Array<ArrayBuffer>));
    },
    async remove(path) {
      await json(await call('DELETE', `/v1/files/${encodePath(path)}`));
    },
    async list(dir) {
      return (await json<{ entries: DirEntry[] }>(await call('GET', `/v1/list/${encodePath(dir)}`))).entries;
    },
    async readJsonDir(dir) {
      return (await json<{ entries: { name: string; data: unknown }[] }>(await call('GET', `/v1/json-dir/${encodePath(dir)}`))).entries;
    },
    async getVaultPath() {
      return (await json<{ path: string | null }>(await call('GET', '/v1/vault'))).path;
    },
    async setVaultPath(path) {
      return (await json<{ path: string }>(await call('POST', '/v1/vault', JSON.stringify({ path })))).path;
    },
  };
}
