// Classes ("spaces"): each has its own sources, units, generated problems,
// summaries, cheat sheets and practice history.

export interface SourceConfig<C = Record<string, unknown>> {
  id: string;
  /** Adapter kind: 'zybooks', 'files', 'custom', 'onenote', 'markdown', 'huskyct', ... */
  kind: string;
  name: string;
  config: C;
  lastSync: string | null;
}

export interface Space {
  id: string;
  name: string;
  createdAt: string;
  sources: SourceConfig[];
}

const LIST_KEY = 'spaces';
const CURRENT_KEY = 'space:current';

export async function listSpaces(): Promise<Space[]> {
  const got = await chrome.storage.local.get(LIST_KEY);
  return ((got[LIST_KEY] ?? []) as Space[]).slice().sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
}

export async function getSpace(id: string): Promise<Space | null> {
  return (await listSpaces()).find((s) => s.id === id) ?? null;
}

let chain: Promise<unknown> = Promise.resolve();
function update<T>(fn: (list: Space[]) => { list: Space[]; result: T }): Promise<T> {
  const next = chain.then(async () => {
    const got = await chrome.storage.local.get(LIST_KEY);
    const { list, result } = fn(((got[LIST_KEY] ?? []) as Space[]).slice());
    await chrome.storage.local.set({ [LIST_KEY]: list });
    return result;
  });
  chain = next.catch(() => {});
  return next;
}

export const newId = (prefix: string) => `${prefix}-${crypto.randomUUID().slice(0, 8)}`;

export const saveSpace = (space: Space) => update((list) => ({ list: [...list.filter((s) => s.id !== space.id), space], result: space }));

/** Applies `fn` to the stored class (if it exists) and saves it. */
export const updateSpace = (id: string, fn: (s: Space) => Space) =>
  update((list) => {
    const i = list.findIndex((s) => s.id === id);
    if (i < 0) return { list, result: null };
    const next = fn(list[i]!);
    list[i] = next;
    return { list, result: next };
  });

export const removeSpace = (id: string) => update((list) => ({ list: list.filter((s) => s.id !== id), result: undefined }));

export async function getCurrentSpaceId(): Promise<string | null> {
  const got = await chrome.storage.local.get(CURRENT_KEY);
  const id = (got[CURRENT_KEY] as string | undefined) ?? null;
  const spaces = await listSpaces();
  return spaces.some((s) => s.id === id) ? id : (spaces[0]?.id ?? null);
}

export const setCurrentSpaceId = (id: string | null) => (id ? chrome.storage.local.set({ [CURRENT_KEY]: id }) : chrome.storage.local.remove(CURRENT_KEY));
