// Binary files (images) that belong to units from non-zyBooks sources: rendered
// slides, images inside PowerPoint/markdown/OneNote content. Kept in IndexedDB
// (chrome.storage is for JSON) and referenced from units as "asset:<id>" URLs.

const DB = 'pluset-assets';
const STORE = 'assets';
export const ASSET_PREFIX = 'asset:';

export const isAssetUrl = (url: string | null | undefined): url is string => !!url && url.startsWith(ASSET_PREFIX);
export const assetUrl = (id: string) => `${ASSET_PREFIX}${id}`;

let dbPromise: Promise<IDBDatabase> | null = null;
function db(): Promise<IDBDatabase> {
  dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function tx<T>(mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  return db().then(
    (d) =>
      new Promise((resolve, reject) => {
        const t = d.transaction(STORE, mode);
        const req = fn(t.objectStore(STORE));
        t.oncomplete = () => resolve(req ? req.result : undefined);
        t.onerror = () => reject(t.error);
        t.onabort = () => reject(t.error);
      }),
  );
}

/** Stores a file; returns its "asset:<id>" URL. `space` prefixes the ID so a class's assets can be removed together. */
export async function putAsset(space: string, blob: Blob): Promise<string> {
  const id = `${space}/${crypto.randomUUID()}`;
  await tx('readwrite', (s) => s.put(blob, id));
  return assetUrl(id);
}

export async function getAsset(url: string): Promise<Blob | null> {
  if (!isAssetUrl(url)) return null;
  return ((await tx('readonly', (s) => s.get(url.slice(ASSET_PREFIX.length)))) as Blob | undefined) ?? null;
}

/** Deletes every asset of a class. */
export async function deleteSpaceAssets(space: string): Promise<void> {
  await tx('readwrite', (s) => s.delete(IDBKeyRange.bound(`${space}/`, `${space}/￿`)));
}

/** Deletes the given assets (e.g. when a unit is replaced or removed). */
export async function deleteAssets(urls: string[]): Promise<void> {
  const ids = urls.filter(isAssetUrl).map((u) => u.slice(ASSET_PREFIX.length));
  if (ids.length) await tx('readwrite', (s) => void ids.forEach((id) => s.delete(id)));
}

const objectUrls = new Map<string, Promise<string>>();

/** A displayable URL for `url`: object URLs for assets, anything else unchanged. */
export function displayUrl(url: string): Promise<string> {
  if (!isAssetUrl(url)) return Promise.resolve(url);
  let p = objectUrls.get(url);
  if (!p) {
    p = getAsset(url).then((b) => (b ? URL.createObjectURL(b) : ''));
    objectUrls.set(url, p);
  }
  return p;
}

/**
 * Makes every <img> whose src is an "asset:" URL show the stored image, now and as
 * content is added later (one observer covers the viewer, summaries, practice...).
 */
export function watchAssetImages(root: Node = document.documentElement): void {
  const fix = (img: HTMLImageElement) => {
    const src = img.getAttribute('src');
    if (!isAssetUrl(src)) return;
    img.dataset.asset = src;
    img.removeAttribute('src');
    void displayUrl(src).then((u) => {
      if (u) img.src = u;
    });
  };
  const scan = (n: Node) => {
    if (n instanceof HTMLImageElement) fix(n);
    else if (n instanceof Element || n instanceof DocumentFragment) n.querySelectorAll('img[src^="asset:"]').forEach((i) => fix(i as HTMLImageElement));
  };
  scan(root);
  new MutationObserver((records) => {
    for (const r of records) {
      if (r.type === 'attributes' && r.target instanceof HTMLImageElement) fix(r.target);
      r.addedNodes.forEach(scan);
    }
  }).observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ['src'] });
}
