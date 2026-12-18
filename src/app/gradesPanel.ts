// Grade target: what the student needs on an upcoming exam (or on average over everything still
// to come) for a letter grade. Their scores come from the HuskyCT gradebook; how the grade is made
// comes from the syllabus, read by the AI model and confirmed (and editable) here.

import { aiEnabled } from '../ai/enabled';
import { createProvider, loadSettings, modelInfo } from '../ai/settings';
import { readStudyGuide, STUDY_GUIDE_ACCEPT } from '../ai/studyGuide';
import type { Space } from '../core/spaces';
import {
  gradeSoFar,
  guessGroup,
  isOpen,
  letterFor,
  needFor,
  roundUp,
  sameItem,
  STANDARD_SCALE,
  type CalcItem,
  type Choice,
  type GradeGroup,
  type Scenario,
} from '../grades/calc';
import { loadGrades, saveGrades, type GradesFile } from '../grades/store';
import { readScheme, type GradingScheme } from '../grades/syllabus';
import { downloadFile, findSyllabus, gradebook, HuskyAuthError, type CourseRef, type GradebookItem } from '../huskyct/api';
import { huskyCourse, withHuskyLogin, type HuskyConfig } from '../sources/huskyct';
import { h } from './dom';
import type { GradesFeature } from './shell';

const errorMessage = (e: unknown) => (e instanceof Error ? e.message : String(e));
const fmt = (n: number) => (Math.round(n * 10) / 10).toLocaleString(undefined, { maximumFractionDigits: 1 });
const num = (v: string, fallback = 0) => {
  const n = Number.parseFloat(v);
  return Number.isFinite(n) ? n : fallback;
};

const emptyScheme = (): GradingScheme => ({ groups: [], assign: {}, planned: [], scale: STANDARD_SCALE, scaleAssumed: true, syllabus: null, notes: [] });

/** The HuskyCT courses of a class's sources. */
export function huskyCourses(space: Space): { name: string; ref: CourseRef }[] {
  return space.sources
    .filter((s) => s.kind === 'huskyct')
    .map((s) => ({ name: (s.config as unknown as HuskyConfig).courseName || s.name, ref: huskyCourse(s.config as unknown as HuskyConfig) }))
    .filter((c): c is { name: string; ref: CourseRef } => c.ref !== null);
}

/** A gradebook's items and the syllabus's planned ones, each placed in a group of the breakdown. */
export function placeGradeItems(s: GradingScheme, items: GradebookItem[]): (CalcItem & { item?: GradebookItem; planned?: boolean; guessed?: boolean })[] {
  const placed = items.filter((i) => i.id in s.assign).map((i) => ({ name: i.name, group: s.assign[i.id]! }));
  const fromBook = items.map((i) => {
    const known = i.id in s.assign;
    const group = known ? s.assign[i.id]! : (guessGroup(i.name, placed) ?? '');
    return { key: i.id, name: i.name, group, possible: i.possible, score: i.score, exempt: i.exempt, item: i, guessed: !known };
  });
  // A planned item gives way once the gradebook has it (the final exam's column shows up).
  const planned = s.planned
    .filter((p) => !fromBook.some((b) => b.group === p.group && sameItem(b.name, p.name)))
    .map((p) => ({ key: `planned:${p.id}`, name: p.name, group: p.group, possible: p.possible, score: null, planned: true }));
  return [...fromBook, ...planned];
}

export function mountGrades(panel: HTMLElement, space: Space): void {
  const courses = huskyCourses(space);
  let course = courses[0] ?? null;
  let file: GradesFile = { scheme: null, choices: {}, exam: null, target: 'A' };
  let items: GradebookItem[] = [];
  let ai = false;
  let busy = false;

  const status = h('p', { class: 'status', role: 'status' });
  const say = (text: string, tone: 'ok' | 'error' | 'info' = 'info') => {
    status.textContent = text;
    status.dataset.tone = tone;
  };
  const result = h('div', { class: 'gr-result', 'aria-live': 'polite' });
  const body = h('div', { class: 'gr-body' });
  const courseSelect = h('select', {}, ...courses.map((c, i) => h('option', { value: String(i) }, c.name))) as HTMLSelectElement;
  courseSelect.addEventListener('change', () => {
    course = courses[Number(courseSelect.value)] ?? null;
    void loadItems();
  });

  panel.replaceChildren(
    h(
      'section',
      { class: 'zy-gen gr-panel' },
      h('h3', {}, 'Grade target'),
      h('p', { class: 'hint' }, 'What you need on an exam for the grade you want, from your HuskyCT grades and the syllabus’s grading breakdown. Pick the exam, say what to assume for work that isn’t graded yet, and choose the grade.'),
      courses.length > 1 ? h('label', { class: 'field' }, h('span', {}, 'HuskyCT course'), courseSelect) : null,
      status,
      result,
      body,
    ),
  );

  if (!course) {
    say('This class has no HuskyCT source. Add the course as a source first: the grades come from its gradebook.', 'error');
    return;
  }

  /* ---------- Saving ---------- */

  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  const save = () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => void saveGrades(space.id, file).catch((e) => say(`Couldn’t save: ${errorMessage(e)}`, 'error')), 400);
  };
  const scheme = () => (file.scheme ??= emptyScheme());

  /* ---------- What's computed ---------- */

  /** Gradebook items and planned ones, each placed in a group. */
  const calcItems = () => (file.scheme ? placeGradeItems(file.scheme, items) : []);

  const scenario = (): Scenario => ({ choices: file.choices, exam: file.exam });

  /** The target percentage: a letter's cutoff, or a number typed in. */
  function targetPct(): { pct: number; label: string } | null {
    const cut = scheme().scale.find((c) => c.letter === file.target);
    if (cut) return { pct: cut.min, label: `${cut.letter} (${fmt(cut.min)}% or more)` };
    const n = Number.parseFloat(file.target);
    return Number.isFinite(n) ? { pct: n, label: `${fmt(n)}%` } : null;
  }

  /** Picks an exam when none is chosen: the final, else an exam, else the first open item. */
  function defaultExam(all: CalcItem[]) {
    const open = all.filter(isOpen);
    if (file.exam && open.some((i) => i.key === file.exam)) return;
    const groupName = (i: CalcItem) => scheme().groups.find((g) => g.id === i.group)?.name ?? '';
    file.exam = (open.find((i) => /final/i.test(i.name + groupName(i))) ?? open.find((i) => /exam|midterm|test/i.test(i.name + groupName(i))) ?? open[0])?.key ?? null;
  }

  function renderResult() {
    const s = file.scheme;
    if (!s || !s.groups.length) {
      result.replaceChildren();
      return;
    }
    const all = calcItems();
    const groups = s.groups;
    const out: (Node | string)[] = [];
    const counted = groups.filter((g) => !g.extraCredit).reduce((t, g) => t + g.weight, 0);
    const soFar = gradeSoFar(groups, all);
    if (soFar.weight > 0) out.push(h('p', {}, `So far, from graded work only: ${fmt(soFar.pct)}% (${letterFor(soFar.pct, s.scale)}), across ${fmt(soFar.weight)}% of the grade.`));
    const t = targetPct();
    const sc = scenario();
    const solving = all.filter((i) => isOpen(i) && (i.key === sc.exam || sc.choices[i.key]?.kind === 'solve'));
    const names = solving.map((i) => i.name);
    const what = names.length === 1 ? names[0]! : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
    if (t) {
      const need = needFor(groups, all, sc, t.pct);
      const big = (text: string, tone: string) => h('p', { class: 'gr-answer', 'data-tone': tone }, text);
      if (need.kind === 'need')
        out.unshift(big(names.length === 1 ? `You need ${fmt(roundUp(need.pct))}% on ${what} for ${t.label}.` : `You need an average of ${fmt(roundUp(need.pct))}% on ${what} for ${t.label}.`, need.pct > 90 ? 'warn' : 'ok'));
      else if (need.kind === 'secured') out.unshift(big(`${t.label} is yours even with 0 on ${what}: you’d finish at ${fmt(need.grade)}% at least.`, 'ok'));
      else if (need.kind === 'out_of_reach')
        out.unshift(
          big(
            `${t.label} is out of reach: 100% on ${what} gives ${fmt(need.best)}% (${letterFor(need.best, s.scale)}).${need.pct !== null ? ` It would take ${fmt(roundUp(need.pct))}%.` : ''}`,
            'error',
          ),
        );
      else out.unshift(big(`With these assumptions you’d finish at ${fmt(need.grade)}% (${letterFor(need.grade, s.scale)}). Pick an exam to see what it needs.`, 'info'));
      // What each letter takes, for the solved-for items.
      if (solving.length) {
        const rows = s.scale
          .filter((c) => c.min > 0)
          .map((c) => {
            const n = needFor(groups, all, sc, c.min);
            const cell = n.kind === 'need' ? `${fmt(roundUp(n.pct))}%` : n.kind === 'secured' ? 'already there' : n.kind === 'out_of_reach' ? 'out of reach' : '';
            return h('li', {}, h('b', {}, c.letter), ` ${cell}`);
          });
        out.push(h('details', { class: 'gr-letters' }, h('summary', {}, names.length === 1 ? `Every letter: what ${what} needs` : 'Every letter: the average needed'), h('ul', {}, ...rows)));
      }
    }
    if (Math.abs(counted - 100) > 0.05 && counted > 0) out.push(h('p', { class: 'hint', 'data-tone': 'warn' }, `The parts’ weights add up to ${fmt(counted)}%, not 100%: grades are scaled to what they add up to. Check the breakdown below.`));
    const empty = groups.filter((g) => !g.extraCredit && g.weight > 0 && !all.some((i) => i.group === g.id));
    if (empty.length) out.push(h('p', { class: 'hint', 'data-tone': 'warn' }, `Nothing is in ${empty.map((g) => g.name).join(', ')} yet, so ${empty.length === 1 ? 'it’s' : 'they’re'} left out. Add an upcoming item for it below, or put a gradebook item in it.`));
    result.replaceChildren(...out);
  }

  /* ---------- The breakdown ---------- */

  function groupRow(g: GradeGroup): HTMLElement {
    const name = h('input', { type: 'text', value: g.name, 'aria-label': 'Part of the grade' }) as HTMLInputElement;
    const weight = h('input', { type: 'number', min: '0', step: 'any', value: String(g.weight), 'aria-label': 'Weight (%)' }) as HTMLInputElement;
    const extra = h('input', { type: 'checkbox', ...(g.extraCredit ? { checked: '' } : {}) }) as HTMLInputElement;
    const combine = h('select', { 'aria-label': 'Combined by' }, h('option', { value: 'points' }, 'By points'), h('option', { value: 'equal' }, 'Each equal')) as HTMLSelectElement;
    combine.value = g.combine;
    const drop = h('input', { type: 'number', min: '0', step: '1', value: String(g.dropLowest), 'aria-label': 'Lowest dropped' }) as HTMLInputElement;
    const del = h('button', { type: 'button', class: 'secondary', 'aria-label': `Remove ${g.name}` }, '✕') as HTMLButtonElement;
    const changed = () => {
      save();
      renderResult();
    };
    name.addEventListener('change', () => {
      g.name = name.value.trim() || g.name;
      save();
      render();
    });
    weight.addEventListener('input', () => {
      g.weight = Math.max(0, num(weight.value));
      changed();
    });
    extra.addEventListener('change', () => {
      g.extraCredit = extra.checked;
      changed();
    });
    combine.addEventListener('change', () => {
      g.combine = combine.value === 'equal' ? 'equal' : 'points';
      changed();
    });
    drop.addEventListener('input', () => {
      g.dropLowest = Math.max(0, Math.floor(num(drop.value)));
      changed();
    });
    del.addEventListener('click', () => {
      const s = scheme();
      s.groups = s.groups.filter((x) => x !== g);
      for (const [k, v] of Object.entries(s.assign)) if (v === g.id) s.assign[k] = '';
      s.planned = s.planned.filter((p) => p.group !== g.id);
      save();
      render();
    });
    return h('tr', {}, h('td', {}, name), h('td', {}, weight), h('td', { class: 'gr-c' }, extra), h('td', {}, combine), h('td', {}, drop), h('td', {}, del));
  }

  function breakdown(): HTMLElement {
    const s = scheme();
    const add = h('button', { type: 'button', class: 'secondary' }, 'Add a part') as HTMLButtonElement;
    add.addEventListener('click', () => {
      const id = `part-${Date.now().toString(36)}`;
      s.groups.push({ id, name: 'New part', weight: 0, extraCredit: false, combine: 'points', dropLowest: 0 });
      save();
      render();
    });
    const cuts = s.scale.map((c) => {
      const input = h('input', { type: 'number', step: 'any', value: String(c.min), 'aria-label': `Lowest percentage for ${c.letter}` }) as HTMLInputElement;
      input.addEventListener('input', () => {
        c.min = num(input.value, c.min);
        save();
        renderResult();
      });
      return h('label', { class: 'gr-cut' }, h('b', {}, c.letter), ' ≥ ', input);
    });
    return h(
      'details',
      { class: 'gr-section', ...(s.groups.length ? {} : { open: '' }) },
      h('summary', {}, h('h4', {}, 'Grading breakdown'), s.syllabus ? h('span', { class: 'zy-muted' }, ` from ${s.syllabus}`) : null),
      s.notes.length ? h('ul', { class: 'gr-notes' }, ...s.notes.map((n) => h('li', {}, n))) : null,
      h(
        'table',
        { class: 'gr-table' },
        h('thead', {}, h('tr', {}, h('th', {}, 'Part'), h('th', {}, 'Weight %'), h('th', {}, 'Extra credit'), h('th', {}, 'Combined'), h('th', {}, 'Drop lowest'), h('th', {}))),
        h('tbody', {}, ...s.groups.map(groupRow)),
      ),
      add,
      h('h4', {}, 'Letter grades'),
      s.scaleAssumed ? h('p', { class: 'hint' }, 'The syllabus gives no letter scale, so the standard one is assumed. Change it if your instructor uses another.') : null,
      h('div', { class: 'gr-scale' }, ...cuts),
      syllabusTools(),
    );
  }

  /** Reading the syllabus: found on HuskyCT, or a file the student picks. */
  function syllabusTools(): HTMLElement {
    const find = h('button', { type: 'button' }, file.scheme?.syllabus ? 'Read the syllabus again' : 'Find and read the syllabus') as HTMLButtonElement;
    const pick = h('input', { type: 'file', accept: STUDY_GUIDE_ACCEPT }) as HTMLInputElement;
    find.disabled = !ai || busy;
    pick.disabled = !ai || busy;
    find.addEventListener('click', () => void readSyllabus(null));
    pick.addEventListener('change', () => {
      const f = pick.files?.[0];
      if (f) void readSyllabus(f);
    });
    return h(
      'div',
      { class: 'gr-syllabus' },
      find,
      h('label', { class: 'field' }, h('span', {}, 'Or read this file as the syllabus'), pick),
      ai ? null : h('p', { class: 'hint' }, 'Reading the syllabus needs an AI model (AI settings). Without one, enter the breakdown above yourself.'),
    );
  }

  async function readSyllabus(picked: File | null) {
    if (!course || busy) return;
    busy = true;
    render();
    try {
      let f = picked;
      if (!f) {
        say('Looking for the syllabus on HuskyCT…');
        const found = await withHuskyLogin(() => findSyllabus(course!.ref), true);
        if (!found.length) throw new Error('No syllabus was found in the course. Pick the file below instead (download it from HuskyCT first).');
        say(`Downloading ${found[0]!.fileName}…`);
        f = await withHuskyLogin(() => downloadFile(course!.ref, found[0]!), true);
      }
      const doc = await readStudyGuide(f);
      const settings = await loadSettings();
      say(`Reading the grading breakdown in ${doc.name} with ${modelInfo(settings, settings.generatorModel)?.label ?? settings.generatorModel}…`);
      const res = await readScheme({ syllabus: doc, course: course.name, items, settings, provider: createProvider(settings) });
      file.scheme = res.scheme;
      file.exam = null;
      save();
      say(`Read the grading breakdown from ${doc.name}${res.cost !== null ? ` ($${res.cost.toFixed(3)})` : ''}. Check it below, then pick the exam.`, 'ok');
    } catch (e) {
      say(e instanceof HuskyAuthError ? e.message : errorMessage(e), 'error');
    } finally {
      busy = false;
      render();
    }
  }

  /* ---------- Items and choices ---------- */

  function choiceControl(i: CalcItem): HTMLElement {
    if (i.key === file.exam) return h('span', { class: 'gr-tag' }, 'Solving for this');
    const c: Choice = file.choices[i.key] ?? { kind: 'full' };
    const kind = h(
      'select',
      { 'aria-label': `What to assume for ${i.name}` },
      h('option', { value: 'full' }, 'Assume 100%'),
      h('option', { value: 'score' }, 'Assume a score'),
      h('option', { value: 'solve' }, 'Not done yet (solve with the exam)'),
    ) as HTMLSelectElement;
    kind.value = c.kind;
    const pct = h('input', { type: 'number', min: '0', step: 'any', value: c.kind === 'score' ? String(c.pct) : '90', 'aria-label': `Score to assume for ${i.name} (%)` }) as HTMLInputElement;
    const pctWrap = h('span', {}, pct, ' %');
    pctWrap.hidden = c.kind !== 'score';
    const set = () => {
      file.choices[i.key] = kind.value === 'score' ? { kind: 'score', pct: Math.max(0, num(pct.value, 90)) } : kind.value === 'solve' ? { kind: 'solve' } : { kind: 'full' };
      if (kind.value === 'full') delete file.choices[i.key];
      pctWrap.hidden = kind.value !== 'score';
      save();
      renderResult();
    };
    kind.addEventListener('change', set);
    pct.addEventListener('input', set);
    return h('span', { class: 'gr-choice' }, kind, pctWrap);
  }

  function groupSelect(i: ReturnType<typeof calcItems>[number]): HTMLElement {
    const s = scheme();
    const sel = h('select', { 'aria-label': `Part of the grade for ${i.name}` }, ...s.groups.map((g) => h('option', { value: g.id }, g.name)), h('option', { value: '' }, 'Doesn’t count')) as HTMLSelectElement;
    sel.value = i.group;
    sel.addEventListener('change', () => {
      if (i.planned) {
        const p = s.planned.find((x) => `planned:${x.id}` === i.key);
        if (p) p.group = sel.value;
      } else s.assign[i.key] = sel.value;
      save();
      render();
    });
    return sel;
  }

  function itemsTable(): HTMLElement {
    const s = scheme();
    const all = calcItems();
    const rows = all.map((i) => {
      const score = i.exempt ? 'exempt' : i.score !== null ? `${fmt(i.score)} / ${fmt(i.possible)}` : `— / ${fmt(i.possible)}`;
      const name: (Node | string)[] = [i.name];
      if (i.planned) name.push(' ', h('span', { class: 'gr-tag' }, 'not on HuskyCT yet'));
      else if (i.guessed && i.group) name.push(' ', h('span', { class: 'gr-tag', 'data-tone': 'warn' }, 'new: check its part'));
      if (i.item?.status === 'NeedsGrading' && i.score !== null) name.push(' ', h('span', { class: 'gr-tag' }, 'still being graded'));
      let extra: HTMLElement | null = null;
      if (i.planned) {
        const p = s.planned.find((x) => `planned:${x.id}` === i.key)!;
        const possible = h('input', { type: 'number', min: '1', step: 'any', value: String(p.possible), 'aria-label': `Points possible for ${p.name}` }) as HTMLInputElement;
        possible.addEventListener('change', () => {
          p.possible = Math.max(1, num(possible.value, p.possible));
          save();
          render();
        });
        const del = h('button', { type: 'button', class: 'secondary', 'aria-label': `Remove ${p.name}` }, '✕') as HTMLButtonElement;
        del.addEventListener('click', () => {
          s.planned = s.planned.filter((x) => x !== p);
          delete file.choices[i.key];
          if (file.exam === i.key) file.exam = null;
          save();
          render();
        });
        extra = h('span', { class: 'gr-planned' }, 'out of ', possible, ' ', del);
      }
      return h(
        'tr',
        isOpen(i) ? { 'data-open': '' } : {},
        h('td', {}, ...name),
        h('td', { class: 'gr-num' }, extra ?? score),
        h('td', {}, groupSelect(i)),
        h('td', {}, isOpen(i) ? choiceControl(i) : ''),
      );
    });
    const addName = h('input', { type: 'text', placeholder: 'e.g. Final Exam', 'aria-label': 'Upcoming item' }) as HTMLInputElement;
    const add = h('button', { type: 'button', class: 'secondary' }, 'Add an upcoming item') as HTMLButtonElement;
    add.disabled = !s.groups.length;
    add.addEventListener('click', () => {
      const name = addName.value.trim() || 'Upcoming item';
      const g = s.groups.find((x) => sameItem(x.name, name)) ?? s.groups.find((x) => !x.extraCredit) ?? s.groups[0]!;
      s.planned.push({ id: `p${Date.now().toString(36)}`, name, group: g.id, possible: 100 });
      save();
      render();
    });
    return h(
      'div',
      { class: 'gr-section' },
      h('h4', {}, 'Your grades'),
      h('p', { class: 'hint' }, 'For work without a score, choose what to assume: full marks, a score you expect, or “not done yet” to work out the average you need on it and the exam together.'),
      h(
        'table',
        { class: 'gr-table gr-items' },
        h('thead', {}, h('tr', {}, h('th', {}, 'Item'), h('th', {}, 'Score'), h('th', {}, 'Part'), h('th', {}, 'Assume'))),
        h('tbody', {}, ...rows),
      ),
      h('div', { class: 'gr-add' }, addName, add),
    );
  }

  function targetControls(): HTMLElement | null {
    const s = file.scheme;
    if (!s?.groups.length) return null;
    const all = calcItems();
    defaultExam(all);
    const open = all.filter(isOpen);
    const exam = h('select', { 'aria-label': 'Exam' }, h('option', { value: '' }, '(none: just show the grade)'), ...open.map((i) => h('option', { value: i.key }, i.name))) as HTMLSelectElement;
    exam.value = file.exam ?? '';
    exam.addEventListener('change', () => {
      file.exam = exam.value || null;
      if (file.exam) delete file.choices[file.exam];
      save();
      render();
    });
    const letters = s.scale.filter((c) => c.min > 0);
    const isLetter = letters.some((c) => c.letter === file.target);
    const target = h('select', { 'aria-label': 'Grade wanted' }, ...letters.map((c) => h('option', { value: c.letter }, c.letter)), h('option', { value: '' }, 'A percentage…')) as HTMLSelectElement;
    target.value = isLetter ? file.target : '';
    const custom = h('input', { type: 'number', step: 'any', value: isLetter ? '' : file.target, placeholder: 'e.g. 91.5', 'aria-label': 'Course percentage wanted' }) as HTMLInputElement;
    custom.hidden = isLetter;
    target.addEventListener('change', () => {
      file.target = target.value || custom.value || '90';
      custom.hidden = Boolean(target.value);
      if (!target.value) custom.value = file.target;
      save();
      renderResult();
    });
    custom.addEventListener('input', () => {
      file.target = custom.value;
      save();
      renderResult();
    });
    return h('div', { class: 'gr-target' }, h('label', { class: 'field' }, h('span', {}, 'Exam'), exam), h('label', { class: 'field' }, h('span', {}, 'Grade wanted'), h('span', { class: 'gr-choice' }, target, custom)));
  }

  /* ---------- Putting it together ---------- */

  function render() {
    if (!file.scheme) {
      // Nothing set up yet: read the syllabus (or start a breakdown by hand).
      const manual = h('button', { type: 'button', class: 'secondary' }, 'Enter the breakdown myself') as HTMLButtonElement;
      manual.addEventListener('click', () => {
        file.scheme = emptyScheme();
        file.scheme.groups.push({ id: 'part-1', name: 'New part', weight: 100, extraCredit: false, combine: 'points', dropLowest: 0 });
        save();
        render();
      });
      body.replaceChildren(h('div', { class: 'gr-section' }, h('h4', {}, 'Grading breakdown'), h('p', { class: 'hint' }, 'First, how your grade is calculated. Pluset can find the syllabus on HuskyCT and have the AI model read its grading section; you check it before it’s used.'), syllabusTools(), manual));
      result.replaceChildren();
      return;
    }
    body.replaceChildren(...[targetControls(), itemsTable(), breakdown()].filter((x): x is HTMLElement => x !== null));
    renderResult();
  }

  async function loadItems() {
    if (!course) return;
    say(`Reading your grades in ${course.name} from HuskyCT…`);
    try {
      items = await withHuskyLogin(() => gradebook(course!.ref), true);
      say(`${items.length} gradebook item${items.length === 1 ? '' : 's'}, ${items.filter((i) => i.score !== null).length} with a score.`, 'ok');
    } catch (e) {
      items = [];
      say(e instanceof HuskyAuthError ? e.message : `Couldn’t read your grades: ${errorMessage(e)}`, 'error');
    }
    render();
  }

  void (async () => {
    [file, ai] = await Promise.all([loadGrades(space.id), aiEnabled().catch(() => false)]);
    await loadItems();
  })();
}

export const gradesFeature: GradesFeature = {
  available: (space) => huskyCourses(space).length > 0,
  mount: mountGrades,
};
