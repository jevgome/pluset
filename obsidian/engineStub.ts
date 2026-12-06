// Stands in for src/engine/client.ts in the Obsidian plugin until the Python worker runs there:
// practice panels show this message instead of a new problem.

import type { LevelVars, MatchRequest, MatchResult } from '../src/engine/runtime';

const NOT_YET = 'practice problems run in the browser extension for now; they’re coming to Obsidian in the next update.';

export async function runLevel(_sharedCode: string, _levelCode: string, _seed: number, _onProgress?: (stage: string) => void): Promise<LevelVars> {
  throw new Error(NOT_YET);
}

export async function matchLevel(_request: MatchRequest): Promise<MatchResult> {
  return { ok: false, error: NOT_YET };
}

export const randomSeed = () => crypto.getRandomValues(new Uint32Array(1))[0] ?? Date.now();
