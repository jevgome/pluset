// Section summaries: the AI rewrites a captured section as complete study notes.
// Every definition, equation (with its symbols, assumptions and special cases),
// note and clarifying detail is kept; figures are explained in words so the notes
// stand on their own without pictures. One request per section, saved locally.

import type { Section } from '../core/model';
import { sectionLabel } from '../core/model';
import { buildBookContext, estimateTokens } from './context';
import { bookContent } from './generate';
import { AiError, costOf, type AiProvider, type Usage } from './provider';
import { modelInfo, type AiSettings } from './settings';

export type SummaryBlockKind = 'heading' | 'paragraph' | 'definition' | 'equation' | 'note' | 'list' | 'table' | 'figure' | 'example';

export interface SummaryBlock {
  kind: SummaryBlockKind;
  /** Heading text, defined term, equation name, note/figure/example title. */
  title: string;
  /** Main text: paragraph, definition, what an equation says, note, figure explanation, example setup. */
  text: string;
  /** Display LaTeX without delimiters (equations, or a key equation in an example). */
  latex: string;
  /** List items; symbol meanings for an equation; solution steps for an example. */
  items: string[];
  /** Assumptions, conditions, limits and special cases (equations and definitions). */
  conditions: string[];
  /** Table rows, first row is the header. */
  rows: string[][];
}

export interface SectionSummary {
  /** Section label, e.g. "8.5". */
  section: string;
  title: string;
  /** One or two sentences: what the section is about and why it matters. */
  overview: string;
  blocks: SummaryBlock[];
  /** The few most important takeaways. */
  key_points: string[];
}

export interface StoredSummary {
  book: string;
  summary: SectionSummary;
  createdAt: string;
  model: string;
  /** Detail level 1-5 (summaries saved before levels existed are 5). */
  detail?: number;
}

export interface DetailLevel {
  level: number;
  name: string;
  hint: string;
}

/** 1 = shortest, 5 = complete notes. */
export const DETAIL_LEVELS: DetailLevel[] = [
  { level: 1, name: 'Essentials', hint: 'The main concepts and equations only; each section reads in under 5 minutes.' },
  { level: 2, name: 'Brief', hint: 'Main concepts, equations with their key assumptions, and the most important notes.' },
  { level: 3, name: 'Standard', hint: 'All equations with their assumptions, the important notes and details, figures in short.' },
  { level: 4, name: 'Detailed', hint: 'Nearly everything, worded more tightly than Complete.' },
  { level: 5, name: 'Complete', hint: 'Every definition, equation, assumption, note and detail, with figures fully explained.' },
];
export const MAX_DETAIL = 5;
export const detailLevel = (n: number) => DETAIL_LEVELS[Math.min(MAX_DETAIL, Math.max(1, Math.round(n))) - 1]!;

const BLOCK_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['kind', 'title', 'text', 'latex', 'items', 'conditions', 'rows'],
  properties: {
    kind: { type: 'string', enum: ['heading', 'paragraph', 'definition', 'equation', 'note', 'list', 'table', 'figure', 'example'] },
    title: { type: 'string' },
    text: { type: 'string' },
    latex: { type: 'string' },
    items: { type: 'array', items: { type: 'string' } },
    conditions: { type: 'array', items: { type: 'string' } },
    rows: { type: 'array', items: { type: 'array', items: { type: 'string' } } },
  },
};

export const SUMMARY_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['title', 'overview', 'blocks', 'key_points'],
  properties: {
    title: { type: 'string' },
    overview: { type: 'string' },
    blocks: { type: 'array', items: BLOCK_SCHEMA },
    key_points: { type: 'array', items: { type: 'string' } },
  },
};

export const SUMMARY_SYSTEM = `You turn a section of a student's zyBooks textbook into complete, easy-to-study notes. You will receive the section's reading, figures (as images and/or descriptions), tables, notes, worked examples, animations' step-by-step descriptions, and the book's activities with their answers and explanations.

The book material is the only source you may use. Every concept, equation, definition, assumption, value and method you write must come from it, in the book's own notation and terminology. Don't add anything the book doesn't say, even if you know it to be true.`;

/** What to include at each detail level (5 is the complete notes). */
function scopeFor(detail: number): string {
  switch (detail) {
    case 1:
      return `Detail level: ESSENTIALS. The student must be able to read this section's notes in under 5 minutes, so keep them to about 500 to 800 words, equations included. Cover only:
- The main concepts of the section, each in a sentence or two.
- The main equations (the ones the section is built around or that its problems use), each with its symbols in a short line and only the assumptions that decide whether it can be used.
- At most a couple of notes, and only if missing them would cause wrong answers.
Leave out worked examples, minor equations and special cases, detailed figure explanations (one sentence at most, only when a figure carries a main idea), tables (unless a short one is essential), and fine detail.

`;
    case 2:
      return `Detail level: BRIEF. About 800 to 1,400 words. Cover the main concepts and definitions, every main equation with its symbols and key assumptions and conditions, and the most important notes and pitfalls. Explain essential figures in a sentence or two. Skip minor special cases, tables of values (unless short and essential) and worked examples (at most a one-line method for the key one).

`;
    case 3:
      return `Detail level: STANDARD. About 1,400 to 2,500 words. Cover every definition and every equation with its symbols, assumptions, conditions and special cases; the notes and details that change how a concept or equation is used; each figure briefly in words; essential tables; and the method of each worked example in two or three lines. Drop repetition and minor asides.

`;
    case 4:
      return `Detail level: DETAILED. Keep nearly everything below, but word it tightly and merge closely related points. Only drop asides that add nothing to understanding or problem solving.

${COMPLETE}`;
    default:
      return COMPLETE;
  }
}

const COMPLETE = `The notes replace re-reading the section, so nothing important may be lost. Shorter wording is good; dropped content is not. Keep:
- Every definition and term, with every qualification the book adds.
- Every equation, with what each symbol means (and its units when the book gives them), what the equation says in words, and how and when it is used.
- Every assumption, condition, restriction and limit of validity, special case and simplified form, sign convention and unit convention. Attach them to the equation or definition they belong to.
- Everything in the book's Note boxes. These add details that matter; keep each one, as a note block next to what it explains.
- Details that sharpen a concept: comparisons, exceptions, common mistakes, typical values or ranges, how to tell cases apart, rules of thumb.
- Insights from the activities' explanations and the animations' descriptions that clarify a concept (as statements, not as questions).
- Each worked example's method: what is given, which equations and assumptions are used, and the steps, briefly.

`;

const FIGURES_FULL = `Figures and animations: the student will not see any pictures, so explain in words everything a figure, chart or animation shows that matters (shapes, directions, trends, which quantity changes how, labels, regions, what is measured where). Use a figure block, titled with the book's label (e.g. "Figure 8.5.2: Pressure distribution"). Reproduce tables of values as table blocks with the book's numbers and units.`;

const FIGURES_SHORT = `Figures and animations: the student will not see any pictures. Include a figure only as far as the detail level above allows, and then explain what it shows in words, in a figure block titled with the book's label. Never refer to a figure as if the student could see it. Include tables only as the detail level allows, as table blocks with the book's numbers and units.`;

export function summaryInstructions(label: string, title: string, detail = MAX_DETAIL): string {
  const level = detailLevel(detail).level;
  return `Write study notes for section ${label} (${title}).

${scopeFor(level)}${level >= 4 ? FIGURES_FULL : FIGURES_SHORT}

Make it digestible: follow the book's order, break it into short headed parts, use short paragraphs and lists, and bold the key terms with <b>…</b>. Don't repeat the same fact in several places. Leave out zyBooks navigation, activity questions themselves, and videos.

Blocks (fields that don't apply are "" or []):
- heading: title = a subsection heading.
- paragraph: text = explanation.
- definition: title = the term, text = its definition, conditions = qualifications or cases.
- equation: title = its name or purpose, latex = the equation (no delimiters; use aligned for several related forms), text = what it says and when to use it, items = symbol meanings like "\\(\\rho\\): density (kg/m³)", conditions = assumptions, validity limits, special cases, conventions.
- note: title = a short label (e.g. "Note" or what it's about), text = the note.
- list: title = optional lead-in, items = the points.
- table: title = the table's label and caption, rows = rows of cells, first row is the header.
- figure: title = the figure's label and caption, text = what it shows, in words.
- example: title = the example's label and topic, text = the setup (given and find), latex = the key equation if useful, items = the solution steps with results.

Text fields: inline math as \\( ... \\); only <b>, <i>, <sub> and <sup> HTML; no Markdown. title (top level): the section title. overview: one or two sentences on what the section covers. key_points: the three to six things most worth remembering.`;
}

export interface SummaryRequest {
  section: Section;
  detail: number;
  settings: AiSettings;
  provider: AiProvider;
  onProgress: (message: string) => void;
  signal?: AbortSignal;
}

export interface SummaryResult {
  stored: StoredSummary;
  usage: Usage;
  cost: number | null;
}

export async function summarizeSection(req: SummaryRequest): Promise<SummaryResult> {
  const { section, settings, provider, onProgress, signal } = req;
  const label = sectionLabel(section);
  const detail = detailLevel(req.detail).level;
  const ctx = await buildBookContext([section], null);
  const sendImages = settings.sendImages && (modelInfo(settings, settings.generatorModel)?.vision ?? false);
  const prefix = await bookContent(ctx, sendImages, onProgress, signal);
  if (signal?.aborted) throw new AiError('cancelled', 'Cancelled.');
  onProgress(`Summarizing ${label} ${section.title} at ${detailLevel(detail).name} detail (about ${Math.round(estimateTokens(ctx.text) / 1000)}k tokens of book material)…`);
  const res = await provider.requestJson({
    model: settings.generatorModel,
    system: SUMMARY_SYSTEM,
    content: [...prefix, { type: 'text', text: summaryInstructions(label, section.title, detail) }],
    schema: SUMMARY_SCHEMA,
    maxTokens: 32_000,
    effort: 'high',
    signal,
  });
  const summary = cleanSummary(res.data, label, section.title);
  if (!summary.blocks.length) throw new AiError('bad_output', `The AI returned an empty summary for ${label}. Try again.`);
  return {
    stored: { book: section.book, summary, createdAt: new Date().toISOString(), model: res.model, detail },
    usage: res.usage,
    cost: costOf(res.usage, modelInfo(settings, settings.generatorModel)),
  };
}

const KINDS = new Set<SummaryBlockKind>(['heading', 'paragraph', 'definition', 'equation', 'note', 'list', 'table', 'figure', 'example']);
const str = (x: unknown) => (typeof x === 'string' ? x.trim() : '');
const strs = (x: unknown) => (Array.isArray(x) ? x.map(str).filter(Boolean) : []);

/** Coerces model output into a well-formed summary (drops empty blocks). */
export function cleanSummary(data: unknown, section: string, fallbackTitle: string): SectionSummary {
  const d = (data ?? {}) as Record<string, unknown>;
  const blocks = (Array.isArray(d.blocks) ? d.blocks : [])
    .map((b: Record<string, unknown> | null): SummaryBlock => {
      const kind = KINDS.has(b?.kind as SummaryBlockKind) ? (b!.kind as SummaryBlockKind) : 'paragraph';
      return {
        kind,
        title: str(b?.title),
        text: str(b?.text),
        latex: str(b?.latex).replace(/^\s*(\$\$?|\\\[|\\\()|(\$\$?|\\\]|\\\))\s*$/g, ''),
        items: strs(b?.items),
        conditions: strs(b?.conditions),
        rows: (Array.isArray(b?.rows) ? b.rows : []).filter(Array.isArray).map((r: unknown[]) => r.map((c) => (typeof c === 'string' ? c.trim() : String(c ?? '')))),
      };
    })
    .filter((b) => b.title || b.text || b.latex || b.items.length || b.rows.length);
  return { section, title: str(d.title) || fallbackTitle, overview: str(d.overview), blocks, key_points: strs(d.key_points) };
}

/* ---------- Storage (per book, keyed by section label) ---------- */

const key = (book: string) => `ai:summaries:${book}`;

export async function loadSummaries(book: string): Promise<Record<string, StoredSummary>> {
  const got = await chrome.storage.local.get(key(book));
  return (got[key(book)] as Record<string, StoredSummary> | undefined) ?? {};
}

let chain: Promise<unknown> = Promise.resolve();
function update(book: string, fn: (all: Record<string, StoredSummary>) => void): Promise<void> {
  const next = chain.then(async () => {
    const all = await loadSummaries(book);
    fn(all);
    await chrome.storage.local.set({ [key(book)]: all });
  });
  chain = next.catch(() => {});
  return next;
}

/** Storage key of a section's summary at a detail level (complete notes keep the plain label, as before levels existed). */
export const summaryKey = (section: string, detail: number) => (detail >= MAX_DETAIL ? section : `${section}@${detail}`);

export const saveSummary = (s: StoredSummary) =>
  update(s.book, (all) => {
    all[summaryKey(s.summary.section, s.detail ?? MAX_DETAIL)] = s;
  });

const DETAIL_KEY = 'summary:detail';

export async function loadDetailPreference(): Promise<number> {
  const got = await chrome.storage.local.get(DETAIL_KEY);
  return detailLevel(Number(got[DETAIL_KEY] ?? MAX_DETAIL) || MAX_DETAIL).level;
}

export const saveDetailPreference = (detail: number) => chrome.storage.local.set({ [DETAIL_KEY]: detail });
