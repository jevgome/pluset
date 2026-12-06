import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

// The obsidian package has types only; on a computer the plugin may use Node's modules.
vi.mock('obsidian', () => ({ Platform: { isDesktopApp: true } }));
(globalThis as { require?: unknown }).require ??= createRequire(import.meta.url);

// A home folder with the helper registered as "npm run helper:install" does on Linux, so the
// plugin finds the launcher, starts the real helper with it, and reaches it through Node.
const home = mkdtempSync(join(tmpdir(), 'pluset-home-'));
const realHome = process.env.HOME;

beforeAll(() => {
  process.env.HOME = home;
  process.env.PLUSET_HELPER_PORT = '0'; // any free port: never the helper you may have running
  const launcher = join(home, 'launch.sh');
  writeFileSync(launcher, `#!/bin/sh\nexec "${process.execPath}" "${resolve('helper/native.mjs')}" "$@"\n`);
  chmodSync(launcher, 0o755);
  const hosts = join(home, '.config', 'chromium', 'NativeMessagingHosts');
  mkdirSync(hosts, { recursive: true });
  writeFileSync(join(hosts, 'com.pluset.helper.json'), JSON.stringify({ name: 'com.pluset.helper', path: launcher, type: 'stdio' }));
});

afterAll(() => {
  process.env.HOME = realHome;
  delete process.env.PLUSET_HELPER_PORT;
});

describe('the Obsidian plugin and the helper', () => {
  it.skipIf(process.platform !== 'linux')('starts the helper with the registered launcher and talks to it', async () => {
    const { findLauncher, helperAccess, helperFetch, stopHelper } = await import('../obsidian/helperLink');
    expect(findLauncher()).toBe(join(home, 'launch.sh'));
    const access = await helperAccess({});
    expect(access.url).toMatch(/^http:\/\/localhost:\d+$/);
    try {
      const res = await helperFetch(`${access.url}/health`, { headers: { authorization: `Bearer ${access.token}` } });
      expect(res.status).toBe(200);
      expect(((await res.json()) as { ok: boolean }).ok).toBe(true);
      // Streams a body and sends one.
      const bad = await helperFetch(`${access.url}/v1/vault`, { method: 'POST', headers: { authorization: `Bearer ${access.token}`, 'content-type': 'application/json' }, body: JSON.stringify({ path: '/nowhere' }) });
      expect(bad.status).toBeGreaterThanOrEqual(400);
      expect(((await bad.json()) as { error?: string }).error).toBeTruthy();
      const wrong = await helperFetch(`${access.url}/health`, { headers: { authorization: 'Bearer nope' } });
      expect(wrong.status).toBe(401);
      // Cancelling a request rejects it as an AbortError.
      const ctl = new AbortController();
      ctl.abort();
      await expect(helperFetch(`${access.url}/health`, { signal: ctl.signal })).rejects.toMatchObject({ name: 'AbortError' });
    } finally {
      stopHelper();
    }
  }, 30_000);
});
