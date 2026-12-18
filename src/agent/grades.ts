// The student's grades as text for the assistant: the HuskyCT gradebook placed in the syllabus's
// breakdown (as the grade target panel set it up), the grade so far, and what the chosen exam needs
// for each letter.

import { huskyCourses, placeGradeItems } from '../app/gradesPanel';
import type { Space } from '../core/spaces';
import { gradeSoFar, isOpen, letterFor, needFor, roundUp, type Need } from '../grades/calc';
import { loadGrades } from '../grades/store';
import { gradebook } from '../huskyct/api';
import { withHuskyLogin } from '../sources/huskyct';

const fmt = (n: number) => String(Math.round(n * 10) / 10);

function needText(need: Need, what: string): string {
  switch (need.kind) {
    case 'need':
      return `needs ${fmt(roundUp(need.pct))}% on ${what}`;
    case 'secured':
      return `secured even with 0 on ${what}`;
    case 'out_of_reach':
      return `out of reach (100% on ${what} gives ${fmt(need.best)}%)`;
    case 'fixed':
      return `finishes at ${fmt(need.grade)}%`;
  }
}

/** The report, or null when the class has no HuskyCT course. `target`: a letter or percentage, or "" for the saved one. */
export async function gradesReport(space: Space, target: string): Promise<string | null> {
  const course = huskyCourses(space)[0];
  if (!course) return null;
  const [file, items] = await Promise.all([loadGrades(space.id), withHuskyLogin(() => gradebook(course.ref), true)]);
  const lines: string[] = [`Grades in ${course.name} (HuskyCT gradebook):`];
  const s = file.scheme;
  const byGroup = new Map(s?.groups.map((g) => [g.id, g.name]) ?? []);
  const all = s ? placeGradeItems(s, items) : items.map((i) => ({ key: i.id, name: i.name, group: '', possible: i.possible, score: i.score, exempt: i.exempt }));
  for (const i of all) {
    const score = i.exempt ? 'exempt' : i.score === null ? 'not graded yet' : `${fmt(i.score)} / ${fmt(i.possible)}${i.possible > 0 ? ` (${fmt((i.score / i.possible) * 100)}%)` : ''}`;
    lines.push(`- ${i.name}${i.group ? ` [${byGroup.get(i.group) ?? i.group}]` : ''}: ${score}`);
  }
  if (!s || !s.groups.length) {
    lines.push('', 'The syllabus’s grading breakdown hasn’t been set up yet, so the course grade can’t be worked out. The grade target panel (now on screen) reads it from the syllabus.');
    return lines.join('\n');
  }
  lines.push('', `Breakdown: ${s.groups.map((g) => `${g.name} ${fmt(g.weight)}%${g.extraCredit ? ' (extra credit)' : ''}${g.dropLowest ? `, lowest ${g.dropLowest} dropped` : ''}`).join('; ')}.`);
  const soFar = gradeSoFar(s.groups, all);
  if (soFar.weight > 0) lines.push(`Grade so far (graded work only): ${fmt(soFar.pct)}% (${letterFor(soFar.pct, s.scale)}), across ${fmt(soFar.weight)}% of the course.`);

  // Which exam: the one chosen in the panel, else the final, else an exam, else the first open item.
  const open = all.filter(isOpen);
  const named = (re: RegExp) => open.find((i) => re.test(`${i.name} ${byGroup.get(i.group) ?? ''}`));
  const exam = open.find((i) => i.key === file.exam) ?? named(/final/i) ?? named(/exam|midterm|test/i) ?? open[0];
  if (!exam) {
    lines.push('Everything is graded.');
    return lines.join('\n');
  }
  const sc = { choices: file.choices, exam: exam.key };
  const assumed = open.filter((i) => i.key !== exam.key && file.choices[i.key]?.kind !== 'solve');
  lines.push(`Solving for: ${exam.name}. Other ungraded work assumed ${assumed.some((i) => file.choices[i.key]) ? 'as set in the grade panel' : 'at full marks'}.`);
  const wanted = target || file.target;
  const cut = s.scale.find((c) => c.letter.toLowerCase() === wanted.toLowerCase());
  const pct = cut ? cut.min : Number.parseFloat(wanted);
  if (Number.isFinite(pct)) lines.push(`For ${cut ? `${cut.letter} (${fmt(cut.min)}%+)` : `${fmt(pct)}%`}: ${needText(needFor(s.groups, all, sc, pct), exam.name)}.`);
  lines.push(`Every letter: ${s.scale.filter((c) => c.min > 0).map((c) => `${c.letter} ${needText(needFor(s.groups, all, sc, c.min), 'it').replace(/ on it/, '')}`).join('; ')}.`);
  return lines.join('\n');
}
