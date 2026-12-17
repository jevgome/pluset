// Builds made by scripts/dev-deploy.mjs reload themselves when a newer one is put in place: they
// carry an ID, and dev-reload.json beside them names the newest. Chrome serves an unpacked
// extension's files from disk, so the file shows the new build as soon as it's written. Ordinary
// builds have no ID and never reload.

declare const __PLUSET_DEV_BUILD__: string | undefined;

/** The ID of this build, or '' for an ordinary build. */
export const DEV_BUILD = typeof __PLUSET_DEV_BUILD__ === 'string' ? __PLUSET_DEV_BUILD__ : '';

const REOPEN_KEY = 'pluset:dev-reopen';
const ALARM = 'pluset-dev-reload';

async function newestBuild(): Promise<string | null> {
  try {
    const r = await fetch(chrome.runtime.getURL('dev-reload.json'), { cache: 'no-store' });
    return r.ok ? ((await r.json()) as { id?: string }).id ?? null : null;
  } catch {
    return null;
  }
}

/** Reloads the extension if a newer build is in place; `reopen`: open the app again afterwards. */
async function reloadIfStale(reopen: boolean): Promise<boolean> {
  const newest = await newestBuild();
  if (!newest || newest === DEV_BUILD) return false;
  if (reopen) await chrome.storage.local.set({ [REOPEN_KEY]: true });
  chrome.runtime.reload();
  return true;
}

/** In the app page: checks every second and a half, so a new build shows up almost at once. */
export function watchDevBuild(): void {
  if (!DEV_BUILD) return;
  const timer = setInterval(() => {
    void reloadIfStale(true).then((reloading) => reloading && clearInterval(timer));
  }, 1500);
}

/** In the service worker: checks every half minute, and opens the app again after a reload from it. */
export function registerDevReload(): void {
  if (!DEV_BUILD) return;
  chrome.alarms.onAlarm.addListener((a) => {
    if (a.name !== ALARM) return;
    void chrome.runtime.getContexts({ contextTypes: [chrome.runtime.ContextType.TAB] }).then((tabs) => reloadIfStale(tabs.length > 0));
  });
  void chrome.alarms.create(ALARM, { periodInMinutes: 0.5 });
  void (async () => {
    const { [REOPEN_KEY]: reopen } = await chrome.storage.local.get(REOPEN_KEY);
    if (!reopen) return;
    await chrome.storage.local.remove(REOPEN_KEY);
    // Chrome may close the app's tabs on a reload: open it again if none came back.
    setTimeout(async () => {
      const tabs = await chrome.runtime.getContexts({ contextTypes: [chrome.runtime.ContextType.TAB] });
      if (!tabs.some((t) => t.documentUrl?.includes('/app.html'))) void chrome.tabs.create({ url: chrome.runtime.getURL('app.html') });
    }, 1500);
  })();
}
