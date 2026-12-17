// A class's grade target setup, kept in its folder (classes/<class>/grades.json): the grading
// breakdown the student confirmed, and their last choices (exam, target, assumptions). The scores
// themselves aren't stored: they're read from HuskyCT each time.

import { readJson, writeJson } from '../core/dataStore';
import { paths } from '../core/layout';
import { dataStore } from '../core/store';
import type { Choice } from './calc';
import type { GradingScheme } from './syllabus';

export interface GradesFile {
  scheme: GradingScheme | null;
  /** What's assumed for each open item (by CalcItem.key). */
  choices: Record<string, Choice>;
  /** The exam the answer is for (CalcItem.key). */
  exam: string | null;
  /** A letter from the scale, or a percentage as text ("91.5"). */
  target: string;
}

export const emptyGrades = (): GradesFile => ({ scheme: null, choices: {}, exam: null, target: 'A' });

export async function loadGrades(space: string): Promise<GradesFile> {
  const f = await readJson<Partial<GradesFile>>(dataStore(), paths.grades(space));
  return { ...emptyGrades(), ...(f ?? {}) };
}

export const saveGrades = (space: string, g: GradesFile) => writeJson(dataStore(), paths.grades(space), g);
