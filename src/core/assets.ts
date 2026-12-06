// Binary files (images) that belong to units from non-zyBooks sources: rendered
// slides, images inside PowerPoint/markdown/OneNote content, PDF text layers. Kept as files in
// the class's folder in the vault (classes/<class>/assets/<file>) and referenced from units as
// "asset:<class>/<file>" URLs.

import { paths } from './layout';
import { dataStore } from './store';

export const ASSET_PREFIX = 'asset:';

export const isAssetUrl = (url: string | null | undefined): url is string => !!url && url.startsWith(ASSET_PREFIX);
export const assetUrl = (id: string) => `${ASSET_PREFIX}${id}`;

const EXTENSIONS: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/svg+xml': 'svg',
  'image/bmp': 'bmp',
  'application/json': 'json',
  'application/pdf': 'pdf',
};
const TYPES = Object.fromEntries(Object.entries(EXTENSIONS).map(([type, ext]) => [ext, type]));

/** The type of a stored file: from its extension, else (files saved before extensions were added) from its first bytes. */
export function assetType(file: string, bytes: Uint8Array): string {
  const ext = /\.([a-z0-9]+)$/i.exec(file)?.[1]?.toLowerCase();
  if (ext && TYPES[ext]) return TYPES[ext];
  const starts = (...b: number[]) => b.every((x, i) => bytes[i] === x);
  if (starts(0x89, 0x50, 0x4e, 0x47)) return 'image/png';
  if (starts(0xff, 0xd8, 0xff)) return 'image/jpeg';
  if (starts(0x47, 0x49, 0x46, 0x38)) return 'image/gif';
  if (starts(0x52, 0x49, 0x46, 0x46) && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return 'image/webp';
  if (starts(0x25, 0x50, 0x44, 0x46)) return 'application/pdf';
  if (starts(0x42, 0x4d)) return 'image/bmp';
  const head = new TextDecoder().decode(bytes.subarray(0, 256)).trimStart();
  if (head.startsWith('<svg') || (head.startsWith('<?xml') && head.includes('<svg'))) return 'image/svg+xml';
  if (head.startsWith('{') || head.startsWith('[')) return 'application/json';
  return 'application/octet-stream';
}

/** "asset:<class>/<file>" → its path in the data folder, or null. */
function assetPath(url: string): string | null {
  if (!isAssetUrl(url)) return null;
  const id = url.slice(ASSET_PREFIX.length);
  const slash = id.indexOf('/');
  if (slash <= 0 || slash === id.length - 1) return null;
  return paths.asset(id.slice(0, slash), id.slice(slash + 1));
}

/** Stores a file; returns its "asset:<class>/<file>" URL. */
export async function putAsset(space: string, blob: Blob): Promise<string> {
  const ext = EXTENSIONS[blob.type.split(';')[0]!.trim().toLowerCase()];
  const file = `${crypto.randomUUID()}${ext ? `.${ext}` : ''}`;
  await dataStore().write(paths.asset(space, file), new Uint8Array(await blob.arrayBuffer()));
  return assetUrl(`${space}/${file}`);
}

export async function getAsset(url: string): Promise<Blob | null> {
  const path = assetPath(url);
  if (!path) return null;
  const bytes = await dataStore().read(path);
  return bytes ? new Blob([bytes as Uint8Array<ArrayBuffer>], { type: assetType(path, bytes) }) : null;
}

/** Deletes every asset of a class. */
export async function deleteSpaceAssets(space: string): Promise<void> {
  await dataStore().remove(paths.assetsDir(space));
}

/** Deletes the given assets (e.g. when a unit is replaced or removed). */
export async function deleteAssets(urls: string[]): Promise<void> {
  for (const path of urls.map(assetPath)) if (path) await dataStore().remove(path);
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
 * Gets these stored images ready to show (so they don't pop in): points them at their images and
 * waits until they're decoded, at most `maxWait` ms.
 */
export async function readyImages(imgs: HTMLImageElement[], maxWait = 400): Promise<void> {
  const ready = Promise.all(
    imgs.map(async (img) => {
      const src = img.dataset.asset ?? img.getAttribute('src') ?? '';
      if (!isAssetUrl(src)) return img.decode().catch(() => {});
      img.dataset.asset = src;
      const url = await displayUrl(src);
      if (!url) return;
      if (img.src !== url) img.src = url;
      await img.decode().catch(() => {});
    }),
  );
  await Promise.race([ready, new Promise((r) => setTimeout(r, maxWait))]);
}

/**
 * Makes every <img> whose src is an "asset:" URL show the stored image, now and as
 * content is added later (one observer covers the viewer, summaries, practice...).
 * Returns a function that stops watching.
 */
export function watchAssetImages(root: Node = document.documentElement): () => void {
  const fix = (img: HTMLImageElement) => {
    const src = img.getAttribute('src');
    if (!isAssetUrl(src)) return;
    img.dataset.asset = src;
    img.removeAttribute('src');
    void displayUrl(src).then((u) => {
      if (u && img.src !== u) img.src = u; // readyImages may have set it already
    });
  };
  const scan = (n: Node) => {
    if (n instanceof HTMLImageElement) fix(n);
    else if (n instanceof Element || n instanceof DocumentFragment) n.querySelectorAll('img[src^="asset:"]').forEach((i) => fix(i as HTMLImageElement));
  };
  scan(root);
  const observer = new MutationObserver((records) => {
    for (const r of records) {
      if (r.type === 'attributes' && r.target instanceof HTMLImageElement) fix(r.target);
      r.addedNodes.forEach(scan);
    }
  });
  observer.observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ['src'] });
  return () => observer.disconnect();
}
