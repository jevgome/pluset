import { describe, expect, it } from 'vitest';
import { courseGrade, gradeSoFar, guessGroup, letterFor, needFor, roundUp, sameItem, STANDARD_SCALE, type CalcItem, type GradeGroup } from '../src/grades/calc';
import { cleanScheme } from '../src/grades/syllabus';
import { gradebook, useHuskyAccess, type GradebookItem } from '../src/huskyct/api';

// A course like CSE 3300/5299 (Fall 2026): homework 20%, projects 10/10/5%, midterm 25%,
// final 30%, popup quizzes up to 3 extra points.
const groups: GradeGroup[] = [
  { id: 'hw', name: 'Homework', weight: 20, extraCredit: false, combine: 'points', dropLowest: 0 },
  { id: 'p1', name: 'Project 1', weight: 10, extraCredit: false, combine: 'points', dropLowest: 0 },
  { id: 'p2', name: 'Project 2', weight: 10, extraCredit: false, combine: 'points', dropLowest: 0 },
  { id: 'p3', name: 'Project 3', weight: 5, extraCredit: false, combine: 'points', dropLowest: 0 },
  { id: 'mid', name: 'Midterm Exam', weight: 25, extraCredit: false, combine: 'points', dropLowest: 0 },
  { id: 'final', name: 'Final Exam', weight: 30, extraCredit: false, combine: 'points', dropLowest: 0 },
  { id: 'quiz', name: 'Popup quizzes', weight: 3, extraCredit: true, combine: 'points', dropLowest: 0 },
];
const it_ = (key: string, group: string, possible: number, score: number | null): CalcItem => ({ key, name: key, group, possible, score });
const items: CalcItem[] = [
  ...[97, 100, 98, 95, 100, 100].map((s, i) => it_(`HW${i + 1}`, 'hw', 100, s)),
  it_('PA1', 'p1', 100, 96),
  it_('PA2', 'p2', 100, 99),
  it_('PA3', 'p3', 100, null),
  it_('Midterm', 'mid', 100, 87),
  it_('Final', 'final', 100, null),
  ...[4, 7, 4, 4, 5, 7, 7].map((s, i) => it_(`Q${i}`, 'quiz', [4, 7, 4, 4, 5, 7, 7][i]!, s)),
];

describe('grade target', () => {
  it('works out what the final needs for an A (PA3 assumed 100)', () => {
    const need = needFor(groups, items, { choices: {}, exam: 'Final' }, 93);
    expect(need.kind).toBe('need');
    // 19.667 + 9.6 + 9.9 + 5 + 21.75 + 3 bonus = 68.917, so 30% × x ≥ 24.083.
    expect(roundUp((need as { pct: number }).pct)).toBe(80.3);
  });

  it('without the quiz bonus, the final needs more', () => {
    const noBonus = groups.filter((g) => !g.extraCredit);
    const need = needFor(noBonus, items, { choices: {}, exam: 'Final' }, 93);
    expect(roundUp((need as { pct: number }).pct)).toBe(90.3);
  });

  it('solves for the average over the exam and work marked not done yet', () => {
    const need = needFor(groups, items, { choices: { PA3: { kind: 'solve' } }, exam: 'Final' }, 93);
    expect(roundUp((need as { pct: number }).pct)).toBe(83.1);
  });

  it('uses an assumed score for an open item', () => {
    const at100 = needFor(groups, items, { choices: {}, exam: 'Final' }, 93) as { pct: number };
    const at50 = needFor(groups, items, { choices: { PA3: { kind: 'score', pct: 50 } }, exam: 'Final' }, 93) as { pct: number };
    // 2.5 fewer points from PA3 → 2.5 / 0.3 more on the final.
    expect(at50.pct - at100.pct).toBeCloseTo(2.5 / 0.3, 5);
  });

  it('says when a grade is already secured, or out of reach', () => {
    expect(needFor(groups, items, { choices: {}, exam: 'Final' }, 60).kind).toBe('secured');
    const out = needFor(groups, items, { choices: {}, exam: 'Final' }, 105);
    expect(out.kind).toBe('out_of_reach');
    expect((out as { best: number }).best).toBeCloseTo(98.917, 2);
  });

  it('gives the grade so far from graded work only, scaled to what was graded', () => {
    const so = gradeSoFar(groups, items);
    expect(so.weight).toBe(65);
    expect(so.pct).toBeCloseTo(((19.6667 + 9.6 + 9.9 + 21.75) / 65) * 100 + 3, 2);
  });

  it('drops the lowest items and can weigh items equally', () => {
    const g: GradeGroup[] = [{ id: 'q', name: 'Quizzes', weight: 100, extraCredit: false, combine: 'equal', dropLowest: 1 }];
    const q = [it_('a', 'q', 10, 5), it_('b', 'q', 20, 20), it_('c', 'q', 5, 4)];
    // Drops a (50%); (100% + 80%) / 2.
    expect(courseGrade(g, q, (i) => i.score! / i.possible).pct).toBeCloseTo(90);
    g[0]!.combine = 'points';
    expect(courseGrade(g, q, (i) => i.score! / i.possible).pct).toBeCloseTo((24 / 25) * 100);
  });

  it('reads letters off the scale', () => {
    expect(letterFor(93, STANDARD_SCALE)).toBe('A');
    expect(letterFor(92.99, STANDARD_SCALE)).toBe('A-');
    expect(letterFor(12, STANDARD_SCALE)).toBe('F');
  });

  it('places new gradebook items next to their siblings, and matches planned items', () => {
    expect(guessGroup('HW7', [{ name: 'HW6', group: 'hw' }])).toBe('hw');
    expect(guessGroup('quiz 7', [{ name: 'Quiz 2.5', group: 'quiz' }])).toBe('quiz');
    expect(guessGroup('Survey', [{ name: 'HW6', group: 'hw' }])).toBeNull();
    expect(sameItem('Final Exam', 'Final exam marks')).toBe(true);
    expect(sameItem('Project 3', 'PA3')).toBe(false);
    expect(sameItem('Final Exam', 'Midterm Exam Marks')).toBe(false);
  });
});

describe('the syllabus’s breakdown', () => {
  const book: GradebookItem[] = [
    { id: '_1_1', name: 'HW1', possible: 100, category: 'Assignment', due: null, score: 97, status: 'Graded', exempt: false },
    { id: '_2_1', name: 'Midterm Exam Marks', possible: 100, category: 'Exam', due: null, score: 87, status: 'Graded', exempt: false },
    { id: '_3_1', name: 'Survey', possible: 0, category: 'Survey', due: null, score: null, status: '', exempt: false },
  ];

  it('turns the model’s answer into a scheme, and assumes the standard scale when there is none', () => {
    const s = cleanScheme(
      {
        groups: [
          { name: 'Homework', weight: 20, extra_credit: false, combine: 'unspecified', drop_lowest: 0 },
          { name: 'Midterm Exam', weight: 25, extra_credit: false, combine: 'points', drop_lowest: 0 },
          { name: 'Final Exam', weight: 30, extra_credit: false, combine: 'points', drop_lowest: 0 },
          { name: 'Popup quizzes', weight: 3, extra_credit: true, combine: 'points', drop_lowest: 0 },
        ],
        items: [
          { id: '_1_1', group: 'Homework' },
          { id: '_2_1', group: 'midterm exam' },
          { id: '_3_1', group: '' },
          { id: '_9_9', group: 'Homework' },
        ],
        planned: [{ name: 'Final Exam', group: 'Final Exam' }, { name: 'Lab', group: 'Nope' }],
        scale: [],
        notes: ['Read "3 extra credits" as up to 3 points.'],
      },
      book,
      'Syllabus.pdf',
    );
    expect(s.groups.map((g) => [g.id, g.combine, g.extraCredit])).toEqual([
      ['homework', 'points', false],
      ['midterm-exam', 'points', false],
      ['final-exam', 'points', false],
      ['popup-quizzes', 'points', true],
    ]);
    expect(s.assign).toEqual({ _1_1: 'homework', _2_1: 'midterm-exam', _3_1: '' });
    expect(s.planned).toEqual([{ id: 'p1', name: 'Final Exam', group: 'final-exam', possible: 100 }]);
    expect(s.scaleAssumed).toBe(true);
    expect(s.scale).toEqual(STANDARD_SCALE);
  });
});

describe('reading the HuskyCT gradebook', () => {
  it('pairs columns with the student’s scores (shown in displayGrade) and leaves out totals', async () => {
    const answers: Record<string, unknown> = {
      '/learn/api/public/v1/users/me': { id: '_7_1' },
      '/learn/api/public/v2/courses/_5_1/gradebook/columns?limit=200': {
        results: [
          { id: '_c1', name: 'HW1', score: { possible: 100 }, gradebookCategoryId: '_k1', grading: { type: 'Attempts', due: '2026-09-18T03:59:00.000Z' } },
          { id: '_c2', name: 'Total', score: { possible: 0 }, grading: { type: 'Calculated' } },
          { id: '_c3', name: 'Hidden', score: { possible: 10 }, availability: { available: 'No' } },
          { id: '_c4', name: 'PA3', score: { possible: 100 }, gradebookCategoryId: '_k1', grading: { type: 'Attempts' } },
        ],
      },
      '/learn/api/public/v2/courses/_5_1/gradebook/users/_7_1?limit=200': {
        results: [
          { columnId: '_c1', status: 'NeedsGrading', displayGrade: { scaleType: 'Score', score: 97 } },
          { columnId: '_c4', status: 'NeedsGrading' },
        ],
      },
      '/learn/api/public/v1/courses/_5_1/gradebook/categories': { results: [{ id: '_k1', title: 'Assignment' }] },
    };
    useHuskyAccess({
      loginHint: '',
      fetch: async (url) => {
        const path = url.replace('http://127.0.0.1:9', '');
        const body = answers[path];
        return new Response(JSON.stringify(body ?? {}), { status: body ? 200 : 404, headers: { 'content-type': 'application/json' } });
      },
    });
    const got = await gradebook({ host: 'http://127.0.0.1:9', courseId: '_5_1' });
    expect(got).toEqual([
      { id: '_c1', name: 'HW1', possible: 100, category: 'Assignment', due: '2026-09-18T03:59:00.000Z', score: 97, status: 'NeedsGrading', exempt: false },
      { id: '_c4', name: 'PA3', possible: 100, category: 'Assignment', due: null, score: null, status: 'NeedsGrading', exempt: false },
    ]);
  });
});
