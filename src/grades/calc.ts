// The grade target calculator: how a course grade is made from its parts (the syllabus's grading
// breakdown), and what score an upcoming exam (or the average of everything still to come) needs
// for a letter grade. Pure: no HuskyCT, no AI, no storage.

export interface GradeGroup {
  id: string;
  /** "Homework", "Midterm Exam", "Popup quizzes". */
  name: string;
  /** Percent of the course grade; for extra credit, the most percentage points it can add. */
  weight: number;
  /** Added on top of the grade instead of being part of it. */
  extraCredit: boolean;
  /** Points: earned ÷ possible over the group. Equal: every item's percentage counts the same. */
  combine: 'points' | 'equal';
  /** How many of the lowest items don't count. */
  dropLowest: number;
}

export interface LetterCut {
  letter: string;
  /** Lowest course percentage that earns it. */
  min: number;
}

/** What's assumed for an item without a score. */
export type Choice = { kind: 'full' } | { kind: 'score'; pct: number } | { kind: 'solve' };

export interface CalcItem {
  /** Gradebook column ID, or "planned:<id>" for an item the syllabus lists that HuskyCT doesn't have yet. */
  key: string;
  name: string;
  /** The group's ID, or "" when it doesn't count. */
  group: string;
  possible: number;
  /** Points earned; null while ungraded. */
  score: number | null;
  exempt?: boolean;
}

/** The standard scale, used when the syllabus gives none. */
export const STANDARD_SCALE: LetterCut[] = [
  { letter: 'A', min: 93 },
  { letter: 'A-', min: 90 },
  { letter: 'B+', min: 87 },
  { letter: 'B', min: 83 },
  { letter: 'B-', min: 80 },
  { letter: 'C+', min: 77 },
  { letter: 'C', min: 73 },
  { letter: 'C-', min: 70 },
  { letter: 'D+', min: 67 },
  { letter: 'D', min: 63 },
  { letter: 'D-', min: 60 },
  { letter: 'F', min: 0 },
];

/** Items whose value is still open: no score, not exempt, and counted. */
export const isOpen = (i: CalcItem) => i.score === null && !i.exempt && i.group !== '';

/** The fraction (0–1, or more with bonus points) an item counts as, or null when it's left out. */
type Value = (item: CalcItem) => number | null;

function groupFraction(g: GradeGroup, items: CalcItem[], value: Value): number | null {
  const vals = items
    .map((i) => ({ i, v: value(i) }))
    .filter((x): x is { i: CalcItem; v: number } => x.v !== null && (x.i.possible > 0 || g.combine === 'equal'));
  if (!vals.length) return null;
  // Drop the lowest percentages, as long as one item is left.
  const drop = Math.min(Math.max(0, Math.floor(g.dropLowest)), vals.length - 1);
  const kept = drop ? [...vals].sort((a, b) => a.v - b.v).slice(drop) : vals;
  if (g.combine === 'equal') return kept.reduce((s, x) => s + x.v, 0) / kept.length;
  const possible = kept.reduce((s, x) => s + x.i.possible, 0);
  return possible > 0 ? kept.reduce((s, x) => s + x.v * x.i.possible, 0) / possible : null;
}

export interface GradeResult {
  /** Course percentage. */
  pct: number;
  /** The weights of the groups that counted (their sum, without extra credit). */
  weight: number;
}

/**
 * The course percentage when each item counts as `value` says. Groups with nothing to count are
 * left out and the others scaled up to fill in (so with graded work only, it's the grade so far).
 */
export function courseGrade(groups: GradeGroup[], items: CalcItem[], value: Value): GradeResult {
  let sum = 0;
  let weight = 0;
  let bonus = 0;
  for (const g of groups) {
    const f = groupFraction(g, items.filter((i) => i.group === g.id && !i.exempt), value);
    if (f === null || g.weight <= 0) continue;
    if (g.extraCredit) bonus += g.weight * f;
    else {
      sum += g.weight * f;
      weight += g.weight;
    }
  }
  return { pct: (weight > 0 ? (sum / weight) * 100 : 0) + bonus, weight };
}

const scored = (i: CalcItem) => (i.score !== null && i.possible > 0 ? i.score / i.possible : i.score !== null ? 1 : null);

/** The grade so far, from graded work only. */
export const gradeSoFar = (groups: GradeGroup[], items: CalcItem[]) => courseGrade(groups, items, scored);

export interface Scenario {
  /** What each open item is assumed to be (missing: assumed full marks), keyed by CalcItem.key. */
  choices: Record<string, Choice>;
  /** The exam the answer is for: always solved for. */
  exam: string | null;
}

/** The keys of the items being solved for: the exam, and every open item marked "not done yet". */
export function solveKeys(items: CalcItem[], s: Scenario): string[] {
  return items.filter((i) => isOpen(i) && (i.key === s.exam || s.choices[i.key]?.kind === 'solve')).map((i) => i.key);
}

/** The course grade when the solved-for items all score `x` (a fraction). */
export function gradeWith(groups: GradeGroup[], items: CalcItem[], s: Scenario, x: number): number {
  const solving = new Set(solveKeys(items, s));
  return courseGrade(groups, items, (i) => {
    if (!isOpen(i)) return scored(i);
    if (solving.has(i.key)) return x;
    const c = s.choices[i.key];
    return c?.kind === 'score' ? c.pct / 100 : 1;
  }).pct;
}

export type Need =
  /** Nothing to solve for: the grade these assumptions give. */
  | { kind: 'fixed'; grade: number }
  /** The target is reached even with 0 on everything solved for. */
  | { kind: 'secured'; grade: number }
  /** The score needed, as a percentage (≤ 100). */
  | { kind: 'need'; pct: number }
  /** Out of reach even with 100: the best grade possible, and the score it would take (null: far beyond). */
  | { kind: 'out_of_reach'; best: number; pct: number | null };

const EPS = 1e-9;

/** What the solved-for items need (all the same score) for a course grade of `target` percent. */
export function needFor(groups: GradeGroup[], items: CalcItem[], s: Scenario, target: number): Need {
  if (!solveKeys(items, s).length) return { kind: 'fixed', grade: gradeWith(groups, items, s, 1) };
  const f = (x: number) => gradeWith(groups, items, s, x);
  const atZero = f(0);
  if (atZero >= target - EPS) return { kind: 'secured', grade: atZero };
  const best = f(1);
  const MAX = 3; // past 300% isn't worth a number
  if (best < target - EPS) return { kind: 'out_of_reach', best, pct: f(MAX) >= target - EPS ? bisect(f, target, 1, MAX) * 100 : null };
  return { kind: 'need', pct: bisect(f, target, 0, 1) * 100 };
}

/** The least x in [lo, hi] with f(x) ≥ target; f doesn't decrease. */
function bisect(f: (x: number) => number, target: number, lo: number, hi: number): number {
  for (let n = 0; n < 60; n++) {
    const mid = (lo + hi) / 2;
    if (f(mid) >= target - EPS) hi = mid;
    else lo = mid;
  }
  return hi;
}

/** The letter a course percentage earns on the scale (highest cut it reaches). */
export function letterFor(pct: number, scale: LetterCut[]): string {
  const sorted = [...scale].sort((a, b) => b.min - a.min);
  return sorted.find((c) => pct >= c.min - EPS)?.letter ?? sorted[sorted.length - 1]?.letter ?? '';
}

/** A percentage needed, rounded up to a tenth so meeting it is enough. */
export const roundUp = (pct: number) => Math.ceil(pct * 10 - 1e-6) / 10;

/** "HW 3", "hw3" and "Homework 3" share the stem "hw"/"homework"; for placing new gradebook items. */
const stem = (name: string) => name.toLowerCase().replace(/\(.*?\)/g, '').replace(/[\d.]+/g, ' ').replace(/[^a-z]+/g, ' ').trim();

/**
 * A group for a gradebook item the breakdown hasn't placed yet: that of an item with the same
 * name apart from its number (HW7 goes where HW6 is), or null.
 */
export function guessGroup(name: string, placed: { name: string; group: string }[]): string | null {
  const s = stem(name);
  if (!s) return null;
  return placed.find((p) => p.group && stem(p.name) === s)?.group ?? null;
}

/** Whether a gradebook item is the one a planned item stood for ("Final Exam" ~ "Final exam marks"). */
export function sameItem(a: string, b: string): boolean {
  const words = (t: string) => stem(t).split(' ').filter((w) => w.length > 2 && !['exam', 'the', 'marks', 'grade', 'score'].includes(w));
  const num = (t: string) => /\d+(\.\d+)?/.exec(t)?.[0] ?? '';
  const wa = words(a);
  const wb = words(b);
  if (num(a) !== num(b)) return false;
  if (!wa.length || !wb.length) return stem(a) === stem(b);
  return wa.some((w) => wb.includes(w));
}
