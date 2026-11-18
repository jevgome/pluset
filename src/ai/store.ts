// Generated problems, stored locally per class (space) and unit so they can be
// practiced again without paying to regenerate them.

import type { AiProblem, ProblemReview } from './schema';

export interface StoredAiProblem {
  id: string;
  /** The class (space) it belongs to. */
  space: string;
  /** Unit label, e.g. "8.5". */
  section: string;
  problem: AiProblem;
  createdAt: string;
  generatorModel: string;
  reviewerModel: string;
  review: ProblemReview | null;
}

type SpaceStore = Record<string, StoredAiProblem[]>;

const key = (space: string) => `ai:problems:${space}`;

async function loadSpace(space: string): Promise<SpaceStore> {
  const got = await chrome.storage.local.get(key(space));
  return (got[key(space)] as SpaceStore | undefined) ?? {};
}

export async function listAiProblems(space: string, sections?: string[]): Promise<StoredAiProblem[]> {
  const store = await loadSpace(space);
  const labels = sections ?? Object.keys(store);
  return labels.flatMap((s) => store[s] ?? []);
}

let chain: Promise<unknown> = Promise.resolve();
function serialized<T>(fn: () => Promise<T>): Promise<T> {
  const next = chain.then(fn);
  chain = next.catch(() => {});
  return next;
}

export function addAiProblems(space: string, problems: StoredAiProblem[]): Promise<void> {
  return serialized(async () => {
    const store = await loadSpace(space);
    for (const p of problems) (store[p.section] ??= []).push(p);
    await chrome.storage.local.set({ [key(space)]: store });
  });
}

export function deleteAiProblem(space: string, section: string, id: string): Promise<void> {
  return serialized(async () => {
    const store = await loadSpace(space);
    store[section] = (store[section] ?? []).filter((p) => p.id !== id);
    await chrome.storage.local.set({ [key(space)]: store });
  });
}

export const newProblemId = () => crypto.randomUUID();

/** Removes every generated problem of a class. */
export const deleteSpaceProblems = (space: string) => chrome.storage.local.remove(key(space));
