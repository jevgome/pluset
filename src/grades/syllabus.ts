// Reading a course's grading breakdown out of its syllabus with the AI model chosen in AI
// settings, given the student's gradebook items so each can be placed in a part of the grade.
// The result is a proposal: the student checks and edits it before it's used.

import { guideContent } from '../ai/cheatSheet';
import { AiError, costOf, type AiProvider } from '../ai/provider';
import { modelInfo, type AiSettings } from '../ai/settings';
import type { StudyGuide } from '../ai/studyGuide';
import type { GradebookItem } from '../huskyct/api';
import { STANDARD_SCALE, type GradeGroup, type LetterCut } from './calc';

/** A syllabus item HuskyCT has no gradebook column for yet (the final exam, before it's set up). */
export interface PlannedItem {
  id: string;
  name: string;
  group: string;
  possible: number;
}

export interface GradingScheme {
  groups: GradeGroup[];
  /** Gradebook column ID → group ID ("" = doesn't count). Columns not listed are placed by guessGroup. */
  assign: Record<string, string>;
  planned: PlannedItem[];
  scale: LetterCut[];
  /** The syllabus gave no letter scale: STANDARD_SCALE is assumed. */
  scaleAssumed: boolean;
  /** The file it was read from, or null when entered by hand. */
  syllabus: string | null;
  /** What the AI wasn't sure of, for the student to check. */
  notes: string[];
}

export const SCHEME_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['groups', 'items', 'planned', 'scale', 'notes'],
  properties: {
    groups: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['name', 'weight', 'extra_credit', 'combine', 'drop_lowest'],
        properties: {
          name: { type: 'string' },
          weight: { type: 'number' },
          extra_credit: { type: 'boolean' },
          combine: { type: 'string', enum: ['points', 'equal', 'unspecified'] },
          drop_lowest: { type: 'number' },
        },
      },
    },
    items: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'group'],
        properties: { id: { type: 'string' }, group: { type: 'string' } },
      },
    },
    planned: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['name', 'group'],
        properties: { name: { type: 'string' }, group: { type: 'string' } },
      },
    },
    scale: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['letter', 'min'],
        properties: { letter: { type: 'string' }, min: { type: 'number' } },
      },
    },
    notes: { type: 'array', items: { type: 'string' } },
  },
};

export const SCHEME_SYSTEM = `You read a course syllabus and work out exactly how the course grade is calculated, so a student can see what they need on upcoming work. Use only what the syllabus says. Never invent weights, drops, curves or letter cutoffs it doesn't state.`;

export function schemeInstructions(course: string, items: GradebookItem[]): string {
  const list = items.map((i) => `- id ${i.id}: "${i.name}" (${i.possible} points${i.category ? `, HuskyCT category ${i.category}` : ''})`).join('\n');
  return `The student is enrolled in "${course}". If the syllabus covers several cross-listed courses or sections, use the rules for this one.

These are the items in the student's HuskyCT gradebook:
${list || '(none yet)'}

Return the grading breakdown:
- groups: each part of the course grade with its own weight, in the syllabus's order. name: the syllabus's name for it. weight: its percent of the course grade. When the syllabus gives separate weights to items inside one part (e.g. "10% for project 1 and project 2, 5% for project 3"), make each separately weighted item its own group ("Project 1" 10, "Project 2" 10, "Project 3" 5). extra_credit: true for bonus that is added on top of the grade (then weight is the most percentage points it can add, e.g. "3 extra credits" → 3). combine: "points" when the syllabus says items are combined by total points, "equal" when each item counts the same, "unspecified" when it doesn't say. drop_lowest: how many of the lowest items in the part are dropped (0 if none).
- items: for every gradebook item above, its id and the name of the group it belongs to (exactly as in groups), or "" if it doesn't count toward the grade (surveys, practice, attendance the syllabus doesn't grade).
- planned: graded work the syllabus lists that has no gradebook item yet (e.g. the final exam), each with its name and group. Leave out anything already in the gradebook.
- scale: the letter-grade cutoffs the syllabus gives (letter and minimum percent), highest first. Empty if the syllabus gives none.
- notes: short notes on anything ambiguous or assumed (e.g. how "3 extra credits" was read, a weight that had to be inferred, weights that don't add up to 100). Empty if nothing.`;
}

export interface SchemeResult {
  scheme: GradingScheme;
  model: string;
  cost: number | null;
}

const str = (x: unknown) => (typeof x === 'string' ? x.trim() : '');
const num = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) ? x : 0);
const slug = (name: string, taken: Set<string>) => {
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'group';
  let id = base;
  for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
  taken.add(id);
  return id;
};

/** Model output as a scheme: groups get IDs, items are placed by group name, unknown names dropped. */
export function cleanScheme(data: unknown, items: GradebookItem[], syllabus: string | null): GradingScheme {
  const d = (data ?? {}) as Record<string, unknown>;
  const taken = new Set<string>();
  const groups: GradeGroup[] = (Array.isArray(d.groups) ? d.groups : [])
    .map((g: Record<string, unknown>) => ({ name: str(g?.name), g }))
    .filter((x) => x.name)
    .map(({ name, g }) => ({
      id: slug(name, taken),
      name,
      weight: Math.max(0, num(g.weight)),
      extraCredit: g.extra_credit === true,
      combine: g.combine === 'equal' ? ('equal' as const) : ('points' as const),
      dropLowest: Math.max(0, Math.floor(num(g.drop_lowest))),
    }));
  const idOf = (name: string) => groups.find((g) => g.name.toLowerCase() === name.toLowerCase())?.id ?? '';
  const known = new Set(items.map((i) => i.id));
  const assign: Record<string, string> = {};
  for (const i of Array.isArray(d.items) ? d.items : []) {
    const id = str((i as Record<string, unknown>)?.id);
    if (known.has(id)) assign[id] = idOf(str((i as Record<string, unknown>)?.group));
  }
  const planned: PlannedItem[] = (Array.isArray(d.planned) ? d.planned : [])
    .map((p: Record<string, unknown>) => ({ name: str(p?.name), group: idOf(str(p?.group)) }))
    .filter((p) => p.name && p.group)
    // Worth what the group's other items are worth (by points, a 100-point exam among 100-point HWs), else 100.
    .map((p, n) => {
      const same = items.filter((i) => assign[i.id] === p.group && i.possible > 0);
      const possible = same.length ? Math.round(same.reduce((s, i) => s + i.possible, 0) / same.length) : 100;
      return { id: `p${n + 1}`, ...p, possible };
    });
  const scale: LetterCut[] = (Array.isArray(d.scale) ? d.scale : [])
    .map((c: Record<string, unknown>) => ({ letter: str(c?.letter), min: num(c?.min) }))
    .filter((c) => c.letter)
    .sort((a, b) => b.min - a.min);
  const notes = (Array.isArray(d.notes) ? d.notes : []).map(str).filter(Boolean);
  return { groups, assign, planned, scale: scale.length ? scale : STANDARD_SCALE, scaleAssumed: !scale.length, syllabus, notes };
}

export async function readScheme(opts: {
  syllabus: StudyGuide;
  course: string;
  items: GradebookItem[];
  settings: AiSettings;
  provider: AiProvider;
  signal?: AbortSignal;
}): Promise<SchemeResult> {
  const { syllabus, settings, provider } = opts;
  const content = [...guideContent(syllabus, settings, `The course syllabus, "${syllabus.name}":`), { type: 'text' as const, text: schemeInstructions(opts.course, opts.items) }];
  const res = await provider.requestJson({
    model: settings.generatorModel,
    system: SCHEME_SYSTEM,
    content,
    schema: SCHEME_SCHEMA,
    maxTokens: 8000,
    effort: 'medium',
    signal: opts.signal,
  });
  const scheme = cleanScheme(res.data, opts.items, syllabus.name);
  if (!scheme.groups.length) throw new AiError('bad_output', `No grading breakdown was found in ${syllabus.name}. Check that it’s the syllabus, or enter the breakdown yourself.`);
  return { scheme, model: res.model, cost: costOf(res.usage, modelInfo(settings, settings.generatorModel)) };
}
