// Generated problems, stored locally per class (space) and unit so they can be
// practiced again without paying to regenerate them.

import { readJson, writeJson } from '../core/dataStore';
import { paths } from '../core/layout';
import { dataStore, serializer } from '../core/store';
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

// Stored per unit: classes/<class>/problems/<unit>.json, a list of that unit's problems.

export async function listAiProblems(space: string, sections?: string[]): Promise<StoredAiProblem[]> {
  const store = dataStore();
  const lists = sections
    ? await Promise.all(sections.map((s) => readJson<StoredAiProblem[]>(store, paths.problems(space, s))))
    : (await store.readJsonDir(paths.problemsDir(space))).map((f) => f.data as StoredAiProblem[]);
  return lists.flatMap((l) => (Array.isArray(l) ? l : [])).map((p) => ({ ...p, space }));
}

const serialized = serializer();

export function addAiProblems(space: string, problems: StoredAiProblem[]): Promise<void> {
  return serialized(async () => {
    const bySection = new Map<string, StoredAiProblem[]>();
    for (const p of problems) bySection.set(p.section, [...(bySection.get(p.section) ?? []), p]);
    for (const [section, added] of bySection) {
      const list = (await readJson<StoredAiProblem[]>(dataStore(), paths.problems(space, section))) ?? [];
      await writeJson(dataStore(), paths.problems(space, section), [...list, ...added]);
    }
  });
}

export function deleteAiProblem(space: string, section: string, id: string): Promise<void> {
  return serialized(async () => {
    const list = (await readJson<StoredAiProblem[]>(dataStore(), paths.problems(space, section))) ?? [];
    const kept = list.filter((p) => p.id !== id);
    if (kept.length) await writeJson(dataStore(), paths.problems(space, section), kept);
    else await dataStore().remove(paths.problems(space, section));
  });
}

export const newProblemId = () => crypto.randomUUID();

/** Removes every generated problem of a class. */
export const deleteSpaceProblems = (space: string) => serialized(() => dataStore().remove(paths.problemsDir(space)));
