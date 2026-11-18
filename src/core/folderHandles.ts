// Folders the student picked (markdown-folder sources). Chrome gives the page a
// folder handle; it can't go in chrome.storage, so it's kept in IndexedDB under an
// ID saved in the source's settings. Access is read-only.

const DB = 'pluset-folders';
const STORE = 'handles';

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

async function tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const d = await db();
  return new Promise((resolve, reject) => {
    const t = d.transaction(STORE, mode);
    const req = fn(t.objectStore(STORE));
    t.oncomplete = () => resolve(req.result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}

export const saveFolderHandle = (id: string, handle: FileSystemDirectoryHandle) => tx('readwrite', (s) => s.put(handle, id)).then(() => {});
export const getFolderHandle = async (id: string) => ((await tx('readonly', (s) => s.get(id))) as FileSystemDirectoryHandle | undefined) ?? null;
export const deleteFolderHandle = (id: string) => tx('readwrite', (s) => s.delete(id)).then(() => {});

type WithPermission = FileSystemDirectoryHandle & {
  queryPermission?(d: { mode: 'read' }): Promise<PermissionState>;
  requestPermission?(d: { mode: 'read' }): Promise<PermissionState>;
};

/**
 * Whether the folder can be read now. With `ask`, Chrome may show its "allow access"
 * prompt, which needs a click (Sync) moments before.
 */
export async function folderAccess(handle: FileSystemDirectoryHandle, ask: boolean): Promise<boolean> {
  const h = handle as WithPermission;
  if (!h.queryPermission) return true;
  if ((await h.queryPermission({ mode: 'read' })) === 'granted') return true;
  if (!ask || !h.requestPermission) return false;
  try {
    return (await h.requestPermission({ mode: 'read' })) === 'granted';
  } catch {
    return false; // no recent click to attach the prompt to
  }
}

/** Chrome's folder picker (read-only), or null if cancelled. Throws if the browser has none. */
export async function pickFolder(): Promise<FileSystemDirectoryHandle | null> {
  const w = window as unknown as { showDirectoryPicker?: (o: { id?: string; mode?: 'read' }) => Promise<FileSystemDirectoryHandle> };
  if (!w.showDirectoryPicker) throw new Error('This browser can’t open folders. Use Chrome or Edge.');
  try {
    return await w.showDirectoryPicker({ id: 'pluset-notes', mode: 'read' });
  } catch (e) {
    if (e instanceof DOMException && e.name === 'AbortError') return null;
    throw e;
  }
}
