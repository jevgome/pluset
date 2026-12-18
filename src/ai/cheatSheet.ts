// Cheat sheets: the AI condenses a study guide and/or captured book sections into a
// dense, mostly-equations reference (with each equation's assumptions and special
// cases) meant to fit on two printed pages (or as many as chosen). Saved locally so they can be
// reopened, with the files they were made from, so a sheet can be revised: the student asks for a
// change, and the model rewrites the sheet from the same materials plus any they add.
// The model also gets the material's pictures when it can read them (figures, slides, and pages
// of notes: handwriting has no text, so the picture is all there is of it).

import { writeJson } from '../core/dataStore';
import { encodeName, paths } from '../core/layout';
import type { Section } from '../core/model';
import { dataStore } from '../core/store';
import { buildBookContext, estimateTokens, type BookImage } from './context';
import { fetchImage } from './generate';
import { AiError, costOf, type AiProvider, type ContentPart, type Usage } from './provider';
import { modelInfo, type AiSettings } from './settings';
import type { StudyGuide } from './studyGuide';

export type CheatItemKind = 'equation' | 'definition' | 'concept';

export interface CheatItem {
  kind: CheatItemKind;
  /** Short name, e.g. "Bernoulli equation" or "Reynolds number". */
  name: string;
  /** Display LaTeX without delimiters (equations); "" otherwise. */
  latex: string;
  /** Symbol meanings (equations) or the definition/concept itself. Inline math as \( … \). */
  text: string;
  /** Assumptions, conditions for using it, special cases, sign conventions. */
  conditions: string[];
  /** Where it comes from: a section label like "8.5", or "Guide". */
  source: string;
}

export interface CheatGroup {
  heading: string;
  items: CheatItem[];
}

export interface CheatSheetContent {
  title: string;
  groups: CheatGroup[];
  /** Topics the study guide lists that the materials don't explain. */
  missing_topics: string[];
}

export type Paper = 'letter' | 'a4';

export interface StoredCheatSheet {
  id: string;
  /** The class (space) it belongs to. */
  space: string;
  createdAt: string;
  model: string;
  guideName: string | null;
  sections: string[];
  focus: string;
  paper: Paper;
  columns: number;
  /** The most printed pages it may take (sheets saved before this was a choice: 2). */
  maxPages?: number;
  /** Downloads include the pages past maxPages too. */
  includeOver?: boolean;
  /** Names of the files kept with it (study guide first when there is one), for revising it. Older sheets kept none. */
  files?: string[];
  /** The changes asked for, oldest first, when it is a revision of another sheet. */
  revisions?: string[];
  sheet: CheatSheetContent;
}

/** Page limits offered, and the default. */
export const PAGE_CHOICES = [1, 2, 3, 4, 5, 6];
export const DEFAULT_PAGES = 2;
export const sheetPages = (s: { maxPages?: number }) => s.maxPages ?? DEFAULT_PAGES;

const ITEM_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['kind', 'name', 'latex', 'text', 'conditions', 'source'],
  properties: {
    kind: { type: 'string', enum: ['equation', 'definition', 'concept'] },
    name: { type: 'string' },
    latex: { type: 'string' },
    text: { type: 'string' },
    conditions: { type: 'array', items: { type: 'string' } },
    source: { type: 'string' },
  },
};

export const CHEAT_SHEET_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['title', 'groups', 'missing_topics'],
  properties: {
    title: { type: 'string' },
    groups: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['heading', 'items'],
        properties: { heading: { type: 'string' }, items: { type: 'array', items: ITEM_SCHEMA } },
      },
    },
    missing_topics: { type: 'array', items: { type: 'string' } },
  },
};

export const CHEAT_SHEET_SYSTEM = `You make exam cheat sheets for a student from their own course materials: a study guide from their course and/or their course material (textbook sections such as zyBooks, with the book's activities and answers; lecture slides; notes, often handwritten).

Pictures of the material may come with it: figures, slides and pages of notes, each labeled with the section it belongs to. They are part of the materials. Read them closely, handwriting included: equations, sketches and worked steps written by hand often appear nowhere in the text, and a page with little or no text is all in its picture.

These materials are the only source you may use. Every equation, definition, concept, assumption, condition and special case you write must come from them, in the book's own notation and terminology. If something isn't in the materials, leave it out, even if you know it to be true.`;

export interface CheatSheetPlan {
  hasGuide: boolean;
  sections: string[];
  focus: string;
  columns: number;
  /** The most printed pages (default 2). */
  pages?: number;
}

export function cheatSheetInstructions(plan: CheatSheetPlan): string {
  const n = plan.pages ?? DEFAULT_PAGES;
  const pagesText = n === 1 ? 'one page' : `${['two', 'three', 'four', 'five', 'six'][n - 2] ?? n} pages`;
  const books = plan.sections.length > 1 ? 's' : '';
  const scope = plan.hasGuide
    ? `The study guide sets the main topics: cover every topic it lists${plan.sections.length ? ', using the book sections for the equations, definitions and conditions behind each topic' : ''}. If it is a practice exam or a problem set, include every equation, definition and condition needed to solve its problems. ${plan.sections.length ? `With room left, add other important equations from section${books} ${plan.sections.join(', ')} that bear on the same topics; the guide's topics come first.` : ''}`.trim()
    : `Cover the most important material of section${books} ${plan.sections.join(', ')}.`;
  // The student's own instructions, over the defaults above and below (but never over the rule to use only the materials).
  const focus = plan.focus.trim()
    ? `\n\nThe student's instructions for this sheet: "${plan.focus.trim()}". Follow them; where they differ from the guidance above or below on what to cover or how to arrange it, they win. Still use only the materials.`
    : '';
  return `Make a cheat sheet that prints on at most ${pagesText} (${plan.columns} narrow columns per page, small font).

${scope}${focus}

What goes on it:
- Mainly equations: at least three quarters of the items. Every equation the student may need to solve problems on these topics, including the special-case and simplified forms the materials use (give those as their own short equation items right after the general form).
- For each equation, in conditions: the assumptions it requires and when it may or may not be used (e.g. steady, incompressible, along a streamline, frictionless, ideal gas, small angles, laminar only, Re < 2300), special cases and limits, and sign or unit conventions. Only conditions the materials state or clearly use.
- text for an equation: what the non-obvious symbols mean, with units when the materials give them, e.g. "\\(\\rho\\): density; \\(V\\): mean velocity". Leave out symbols any student knows (g, π) and leave text "" when nothing needs explaining.
- definitions and concepts only where the study guide lists them or the equations need them (key terms, dimensionless groups, rules of thumb, how to choose between equations). Keep each to one line or two.
- No examples, derivations, worked problems or filler. Write in terse fragments, not sentences.

Size: it must fit ${pagesText}, so be dense and selective. Aim for roughly ${25 * n} to ${45 * n} items and about ${(1250 * n).toLocaleString('en-US')} to ${(1750 * n).toLocaleString('en-US')} words in total including math. Prefer more equations with brief conditions over long explanations.

Organization: group items by topic in the order of the study guide (or the book), with short group headings. title: a short title for the sheet (course topic or exam name).

Fields:
- latex: the equation as LaTeX without delimiters (no $, \\[ or \\( around it). Use the materials' notation. For an equation with several forms, use aligned or put the forms side by side with \\quad. "" for definitions and concepts.
- name, text and conditions: plain text; inline math as \\( ... \\). No Markdown, no HTML.
- source: the section label the item comes from (e.g. "${plan.sections[0] ?? '8.5'}"), or "Guide" if it comes only from the study guide.
- missing_topics: topics the study guide lists that the materials don't explain well enough to put on the sheet (empty if none). Don't invent content for them.`;
}

export interface CheatSheetRequest {
  guide: StudyGuide | null;
  sections: Section[];
  focus: string;
  columns: number;
  /** The most printed pages (default 2). */
  pages?: number;
  /** More files from the student (added when revising), sent after the study guide. */
  extra?: StudyGuide[];
  /** Revise this sheet as the student asks, instead of writing a new one. */
  revise?: Revision;
  settings: AiSettings;
  provider: AiProvider;
  onProgress: (message: string) => void;
  signal?: AbortSignal;
}

export interface Revision {
  sheet: CheatSheetContent;
  /** The change the student asks for. */
  request: string;
  /** What was added for this revision (sections, files), to say so. */
  added: string[];
}

/** Told after the usual instructions when revising: the sheet as it is, and the change asked for. */
export function revisionInstructions(r: Revision, pages = DEFAULT_PAGES): string {
  const current = { title: r.sheet.title, groups: r.sheet.groups, missing_topics: r.sheet.missing_topics };
  const added = r.added.length ? ` Material added for this revision: ${r.added.join('; ')}.` : '';
  return `This is a revision. The student already has this cheat sheet, in the format above:
<current_sheet>
${JSON.stringify(current)}
</current_sheet>

The student asks for this change: "${r.request.trim()}"

Return the whole revised sheet. Make the change they ask for, from the materials above.${added} Keep everything the change doesn't touch as it is (same wording, order and grouping), unless something has to go to stay within ${pages === 1 ? 'one page' : `${pages} pages`}. Anything new must still come only from the materials, and where the change asks for something the materials don't have, list it in missing_topics instead of inventing it.`;
}

export interface CheatSheetResult {
  sheet: CheatSheetContent;
  model: string;
  usage: Usage;
  cost: number | null;
}

/** Will the configured model read PDFs and images directly (it can, and sending them is on)? */
export function readsFiles(settings: AiSettings): boolean {
  return settings.sendImages && (modelInfo(settings, settings.generatorModel)?.vision ?? false);
}

/** Most pictures one cheat sheet sends, and how many bytes of them (requests are capped at 32 MB). */
export const CHEAT_MAX_IMAGES = 60;
const CHEAT_IMAGE_BYTES = 18_000_000;

/**
 * The pictures worth sending, in reading order: those with the least text first (handwritten
 * pages, scans, diagrams: what the text doesn't already say), as many as fit.
 */
export function pickImages(images: BookImage[], max = CHEAT_MAX_IMAGES): BookImage[] {
  const seen = new Set<string>();
  const unique = images.filter((img) => !seen.has(img.url) && (seen.add(img.url), true));
  const order = new Map(unique.map((img, i) => [img, i]));
  const chosen = [...unique].sort((a, b) => a.textChars - b.textChars || order.get(a)! - order.get(b)!).slice(0, max);
  return chosen.sort((a, b) => order.get(a)! - order.get(b)!);
}

/** The pictures as request content, each after a line saying what it is. */
async function imageContent(images: BookImage[], signal?: AbortSignal): Promise<{ parts: ContentPart[]; sent: number }> {
  const fetched = await Promise.all(images.map((img) => fetchImage(img, signal)));
  const parts: ContentPart[] = [];
  let bytes = 0;
  let sent = 0;
  images.forEach((img, i) => {
    const part = fetched[i];
    if (!part || part.type !== 'image') return;
    const size = Math.ceil((part.data.length * 3) / 4);
    if (bytes + size > CHEAT_IMAGE_BYTES) return;
    bytes += size;
    sent++;
    parts.push({ type: 'text', text: `[Picture from section ${img.section}: ${img.label}${img.caption ? `: ${img.caption}` : ''}]` }, part);
  });
  return { parts, sent };
}

/** The study guide as request content: the PDF/image itself when the model can read it, otherwise its text. */
export function guideContent(guide: StudyGuide, settings: AiSettings, label = `The student's study guide, "${guide.name}":`): ContentPart[] {
  const direct = readsFiles(settings);
  if (direct && guide.pdf && (guide.pages ?? 0) <= 100) {
    return [{ type: 'text', text: label }, { type: 'document', mediaType: 'application/pdf', data: guide.pdf, title: guide.name }];
  }
  if (direct && guide.image) return [{ type: 'text', text: label }, { type: 'image', ...guide.image }];
  if (guide.text.trim()) return [{ type: 'text', text: `${label}\n<study_guide>\n${guide.text}\n</study_guide>` }];
  if (guide.image) throw new AiError('other', `This AI model can only read text, and ${guide.name} is an image. Use a PDF or Word file with text.`);
  throw new AiError('other', `No text could be read from ${guide.name} (it may be a scanned PDF), and this AI model can only read text. Use a file with selectable text.`);
}

export async function generateCheatSheet(req: CheatSheetRequest): Promise<CheatSheetResult> {
  const { settings, provider, onProgress, signal } = req;
  const extra = req.extra ?? [];
  if (!req.guide && req.sections.length === 0 && !extra.length) throw new AiError('other', 'Add a study guide or tick some sections in the library first.');
  const labels = req.sections.map((s) => s.unit);

  const content: ContentPart[] = [];
  if (req.guide) content.push(...guideContent(req.guide, settings));
  for (const file of extra) content.push(...guideContent(file, settings, `Another file from the student, "${file.name}":`));
  let bookTokens = 0;
  let pictures = 0;
  if (req.sections.length) {
    onProgress('Reading the sections…');
    const ctx = await buildBookContext(req.sections, null);
    bookTokens = estimateTokens(ctx.text);
    if (readsFiles(settings) && ctx.images.length) {
      const chosen = pickImages(ctx.images);
      onProgress(`Getting ${chosen.length} picture${chosen.length === 1 ? '' : 's'} (figures, slides, note pages)…`);
      const images = await imageContent(chosen, signal);
      content.push(...images.parts);
      pictures = images.sent;
    }
    content.push({ type: 'text', text: `<book_material>\n${ctx.text}\n</book_material>`, cacheable: true });
  }
  if (signal?.aborted) throw new AiError('cancelled', 'Cancelled.');
  content.push({ type: 'text', text: cheatSheetInstructions({ hasGuide: Boolean(req.guide), sections: labels, focus: req.focus, columns: req.columns, pages: req.pages }) });
  if (req.revise) content.push({ type: 'text', text: revisionInstructions(req.revise, req.pages) });

  const what = [req.guide && `the study guide`, extra.length && `${extra.length} more file${extra.length === 1 ? '' : 's'}`, labels.length && `section${labels.length > 1 ? 's' : ''} ${labels.join(', ')}`].filter(Boolean).join(', ');
  const size = [bookTokens && `about ${Math.round(bookTokens / 1000)}k tokens of book material`, pictures && `${pictures} picture${pictures === 1 ? '' : 's'}`].filter(Boolean).join(' and ');
  const sizeNote = size ? ` (${size})` : '';
  onProgress(`${req.revise ? 'Revising' : 'Writing'} the cheat sheet from ${what} with ${modelInfo(settings, settings.generatorModel)?.label ?? settings.generatorModel}${sizeNote}…`);
  const res = await provider.requestJson({
    model: settings.generatorModel,
    system: CHEAT_SHEET_SYSTEM,
    content,
    schema: CHEAT_SHEET_SCHEMA,
    // More pages, more to write.
    maxTokens: (req.pages ?? DEFAULT_PAGES) > 2 ? 64_000 : 32_000,
    effort: 'high',
    signal,
  });
  const sheet = cleanSheet(res.data);
  if (!sheet.groups.some((g) => g.items.length)) throw new AiError('bad_output', 'The AI returned an empty cheat sheet. Try again.');
  return { sheet, model: res.model, usage: res.usage, cost: costOf(res.usage, modelInfo(settings, settings.generatorModel)) };
}

const str = (x: unknown) => (typeof x === 'string' ? x.trim() : '');

/** Coerces model output into a well-formed sheet (drops empty items and groups). */
export function cleanSheet(data: unknown): CheatSheetContent {
  const d = (data ?? {}) as Partial<Record<keyof CheatSheetContent, unknown>>;
  const groups = (Array.isArray(d.groups) ? d.groups : [])
    .map((g: Partial<Record<keyof CheatGroup, unknown>>): CheatGroup => ({
      heading: str(g?.heading),
      items: (Array.isArray(g?.items) ? g.items : [])
        .map((i: Partial<Record<keyof CheatItem, unknown>>): CheatItem => ({
          kind: i?.kind === 'definition' || i?.kind === 'concept' ? i.kind : 'equation',
          name: str(i?.name),
          latex: str(i?.latex).replace(/^\s*(\$\$?|\\\[|\\\()|(\$\$?|\\\]|\\\))\s*$/g, ''),
          text: str(i?.text),
          conditions: (Array.isArray(i?.conditions) ? i.conditions : []).map(str).filter(Boolean),
          source: str(i?.source),
        }))
        .filter((i) => i.name || i.latex || i.text),
    }))
    .filter((g) => g.items.length);
  return {
    title: str(d.title) || 'Cheat sheet',
    groups,
    missing_topics: (Array.isArray(d.missing_topics) ? d.missing_topics : []).map(str).filter(Boolean),
  };
}

/* ---------- Storage: classes/<class>/cheatsheets/<id>.json ---------- */

/** The class's cheat sheets, newest first. */
export async function listCheatSheets(space: string): Promise<StoredCheatSheet[]> {
  return (await dataStore().readJsonDir(paths.cheatSheetsDir(space)))
    .map((f) => f.data as StoredCheatSheet)
    .filter((s) => typeof s?.id === 'string' && typeof s.createdAt === 'string')
    .map((s) => ({ ...s, space }))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export const saveCheatSheet = (s: StoredCheatSheet) => writeJson(dataStore(), paths.cheatSheet(s.space, s.id), s);
export async function deleteCheatSheet(s: Pick<StoredCheatSheet, 'space' | 'id'>) {
  await dataStore().remove(paths.cheatSheet(s.space, s.id));
  await dataStore().remove(paths.cheatSheetFiles(s.space, s.id));
}

/** Keeps `files` with the sheet (under cheatsheets/files/<id>/); returns their names, as kept. */
export async function keepSheetFiles(space: string, id: string, files: File[]): Promise<string[]> {
  const names: string[] = [];
  for (const file of files) {
    let name = file.name || 'file';
    for (let n = 2; names.some((x) => x.toLowerCase() === name.toLowerCase()); n++) name = `${n} ${file.name}`;
    await dataStore().write(`${paths.cheatSheetFiles(space, id)}/${encodeName(name)}`, new Uint8Array(await file.arrayBuffer()));
    names.push(name);
  }
  return names;
}

/** The files kept with a sheet, in order; ones that have gone missing are left out. */
export async function sheetFiles(s: Pick<StoredCheatSheet, 'space' | 'id' | 'files'>): Promise<File[]> {
  const out: File[] = [];
  for (const name of s.files ?? []) {
    const bytes = await dataStore().read(`${paths.cheatSheetFiles(s.space, s.id)}/${encodeName(name)}`);
    if (bytes) out.push(new File([bytes as Uint8Array<ArrayBuffer>], name));
  }
  return out;
}
export const deleteSpaceCheatSheets = (space: string) => dataStore().remove(paths.cheatSheetsDir(space));
