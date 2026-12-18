// The assistant's tools: what it can look up (classes, items, their text, grades) and what it can
// do on Pluset's screen (open items, compare them side by side, play an animation, make a cheat
// sheet...). Looking things up reads Pluset's data directly; the screen is driven through the
// AgentHost the main screen (shell.ts) provides.

import { listCheatSheets, sheetPages, type StoredCheatSheet } from '../ai/cheatSheet';
import { buildBookContext, type BookImage } from '../ai/context';
import { titleAddsToLabel, type Section } from '../core/model';
import { listSpaces, type Space } from '../core/spaces';
import { listUnits, loadUnit, type UnitMeta } from '../core/storage';
import { gradesReport } from './grades';

/** What the assistant can do on the main screen. */
export interface AgentHost {
  /** The class shown now. */
  currentClass(): Space | null;
  switchClass(id: string): Promise<void>;
  /** The item open in the viewer (its label), if one is. */
  openItem(): string | null;
  ticked(): string[];
  setTicked(units: string[]): void;
  /** Opens one item in the viewer. */
  open(unit: string): Promise<void>;
  /** Shows two or more items side by side. */
  compare(units: string[]): Promise<void>;
  /** Opens the item and starts its `n`th animation (1-based). Says what happened. */
  playAnimation(unit: string, n: number): Promise<string>;
  /** Opens the cheat sheet maker for the ticked items, filled in, and starts it. */
  cheatSheet(instructions: string, pages: number): void;
  /** Opens a saved cheat sheet (by id) of the class shown. */
  showCheatSheet(id: string): void;
  /** Writes summaries of the ticked items in the viewer. */
  summarize(): void;
  /** Generates `count` practice problems for the ticked items in the viewer. */
  generate(count: number): void;
  /** Starts a practice session on the ticked items. */
  practice(): void;
  /** Shows the grade target panel (false: the class has no gradebook). */
  showGrades(): boolean;
}

export const TOOL_NAMES = [
  'list_items',
  'search',
  'read_items',
  'open_items',
  'play_animation',
  'grades',
  'tick_items',
  'make_cheat_sheet',
  'cheat_sheets',
  'show_cheat_sheet',
  'summarize',
  'generate_problems',
  'practice',
  'switch_class',
] as const;
export type ToolName = (typeof TOOL_NAMES)[number];

/** One tool call, in the flat shape every provider's structured output can follow. */
export interface ToolCall {
  tool: ToolName;
  /** A class's name ("" for the current class). */
  class: string;
  /** Item labels (or titles). */
  items: string[];
  /** A search query, instructions, a question or a target grade, depending on the tool. */
  text: string;
  /** A count, page limit or animation number, depending on the tool (0 when unused). */
  number: number;
}

/** How each tool is described to the model. */
export const TOOL_DOCS = `- list_items: the class's items (label, title, folder). text: words to filter by, or "" for all.
- search: finds the items whose content mentions text (all its words). Use when the title alone won't say where something is.
- read_items: the full content of up to 6 items (text; figures and slides as images when possible). Read before answering about an item's content.
- open_items: shows items on the student's screen. One item: opens it. 2 to 4 items: side by side, to compare.
- play_animation: opens items[0] and plays its animation number \`number\` (1 for its first; read_items lists them).
- grades: the student's grades in the class (HuskyCT gradebook and the syllabus's breakdown), the grade so far and what the next exam needs; also shows the grade panel. text: a target grade ("A-", "90") or "" for the one they chose.
- tick_items: ticks exactly these items in the library (what practice, summaries and cheat sheets use).
- make_cheat_sheet: ticks items and starts making a cheat sheet of them on screen (takes a few minutes; it shows when done). text: instructions for it, or "". number: page limit (1-6, 0 for 2).
- cheat_sheets: the class's saved cheat sheets. number 0: lists them (numbered, newest first). number n: the full content of sheet n (every equation, definition and condition), to answer from it or compare it with the items.
- show_cheat_sheet: opens saved cheat sheet \`number\` (from cheat_sheets' list) on screen, where it can be printed or downloaded.
- summarize: ticks items and writes study notes of them on screen.
- generate_problems: ticks items and generates \`number\` new practice problems (3, 5 or 8) for them on screen.
- practice: ticks items and starts a practice session on them.
- switch_class: shows another class (class: its name). Other tools also take class to look in another class without switching.`;

export interface ToolResult {
  /** What the model is told. */
  text: string;
  /** Pictures to show the model with it (read_items). */
  images?: BookImage[];
  /** A short line for the student while the assistant works. */
  activity: string;
}

const MAX_LIST = 300;
const MAX_READ = 6;
const MAX_ITEM_CHARS = 30_000;
const MAX_READ_CHARS = 70_000;

const norm = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').trim();
const words = (q: string) => norm(q).split(' ').filter(Boolean);
const itemName = (m: { unit: string; title: string }) => (titleAddsToLabel(m.unit, m.title) ? `${m.unit} ${m.title}` : m.unit);
const listLine = (m: UnitMeta) => `${m.unit}${titleAddsToLabel(m.unit, m.title) ? ` — ${m.title}` : ''}${m.folder?.length ? `  [${m.folder.join(' / ')}]` : ''}`;

/** A class by id or name (exact first, then one name containing it); the current class for "". */
async function findClass(host: AgentHost, name: string): Promise<Space> {
  const current = host.currentClass();
  if (!name.trim()) {
    if (!current) throw new Error('There are no classes yet.');
    return current;
  }
  const spaces = await listSpaces();
  const n = norm(name);
  const found = spaces.find((s) => s.id === name || norm(s.name) === n) ?? spaces.filter((s) => norm(s.name).includes(n));
  if (!Array.isArray(found)) return found;
  if (found.length === 1) return found[0]!;
  throw new Error(`${found.length ? 'More than one' : 'No'} class matches "${name}". The classes: ${spaces.map((s) => s.name).join('; ')}.`);
}

/**
 * Items by label (as listed), else by title: exact first, then a title or name containing it.
 * Throws naming what isn't found.
 */
export function matchItems(metas: UnitMeta[], wanted: string[]): UnitMeta[] {
  const out: UnitMeta[] = [];
  const missing: string[] = [];
  for (const w of wanted) {
    const n = norm(w);
    if (!n) continue;
    const m =
      metas.find((x) => norm(x.unit) === n) ??
      metas.find((x) => norm(x.title) === n || norm(itemName(x)) === n) ??
      metas.find((x) => norm(itemName(x)).startsWith(n)) ??
      metas.find((x) => norm(itemName(x)).includes(n));
    if (m) {
      if (!out.includes(m)) out.push(m);
    } else missing.push(w);
  }
  if (missing.length) throw new Error(`No item matches ${missing.map((m) => `"${m}"`).join(', ')}. Use list_items or search to find the labels.`);
  return out;
}

/** Each item's text, kept while its file is unchanged (searching reads every item once). */
const textCache = new Map<string, { at: string; text: string; images: BookImage[]; animations: string[] }>();

async function itemText(m: UnitMeta): Promise<{ text: string; images: BookImage[]; animations: string[] } | null> {
  const key = `${m.space}/${m.unit}`;
  const hit = textCache.get(key);
  if (hit && hit.at === m.fetchedAt) return hit;
  const section = await loadUnit(m.space, m.unit).catch(() => null);
  if (!section) return null;
  const ctx = await buildBookContext([section], null);
  const entry = { at: m.fetchedAt, text: ctx.text, images: ctx.images, animations: animations(section) };
  textCache.set(key, entry);
  while (textCache.size > 400) textCache.delete(textCache.keys().next().value!);
  return entry;
}

const animations = (s: Section) => s.blocks.flatMap((b) => (b.kind === 'animation' ? [b.caption.replace(/<[^>]+>/g, '').trim() || '(untitled)'] : []));

/** Runs `fn` on every item, a few at a time. */
async function eachItem<T>(metas: UnitMeta[], fn: (m: UnitMeta) => Promise<T>): Promise<T[]> {
  const out: T[] = new Array(metas.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(8, metas.length) }, async () => {
      while (next < metas.length) {
        const i = next++;
        out[i] = await fn(metas[i]!);
      }
    }),
  );
  return out;
}

function snippet(text: string, terms: string[]): string {
  const lower = text.toLowerCase();
  const at = Math.max(0, ...terms.map((t) => lower.indexOf(t)).filter((i) => i >= 0).slice(0, 1));
  return text.slice(Math.max(0, at - 120), at + 200).replace(/\s+/g, ' ').trim();
}

const names = (metas: UnitMeta[]) => metas.map((m) => m.unit).join(', ');

const sheetLine = (s: StoredCheatSheet) =>
  `"${s.sheet.title}" (${s.createdAt.slice(0, 10)}; ${s.sections.length ? `from ${s.sections.join(', ')}` : 'from no items'}${s.guideName ? `; study guide "${s.guideName}"` : ''}${s.focus.trim() ? `; instructions: ${s.focus.trim().replace(/\s+/g, ' ')}` : ''}; ${sheetPages(s)} page limit; ${s.sheet.groups.reduce((n, g) => n + g.items.length, 0)} entries)`;

function pickSheet(sheets: StoredCheatSheet[], n: number): StoredCheatSheet {
  const s = sheets[n - 1];
  if (!s) throw new Error(sheets.length ? `Give number 1 to ${sheets.length} (see cheat_sheets).` : 'This class has no saved cheat sheets.');
  return s;
}

/** A saved cheat sheet as text: every entry, with its LaTeX, conditions and source. */
export function sheetText(s: StoredCheatSheet): string {
  const out = [`Cheat sheet ${sheetLine(s)}`];
  for (const g of s.sheet.groups) {
    out.push(`\n## ${g.heading}`);
    for (const it of g.items) {
      const parts = [`- [${it.kind}] ${it.name}`];
      if (it.latex.trim()) parts.push(`: $$${it.latex.trim()}$$`);
      if (it.text.trim()) parts.push(` — ${it.text.trim()}`);
      if (it.conditions.length) parts.push(` (when: ${it.conditions.join('; ')})`);
      if (it.source.trim()) parts.push(` [${it.source.trim()}]`);
      out.push(parts.join(''));
    }
  }
  if (s.sheet.missing_topics.length) out.push(`\nTopics from the guide the materials didn't explain: ${s.sheet.missing_topics.join('; ')}`);
  return out.join('\n');
}

export async function runTool(host: AgentHost, call: ToolCall): Promise<ToolResult> {
  const space = await findClass(host, call.class);
  const other = space.id !== host.currentClass()?.id;
  const metas = await listUnits(space.id);
  const visible = (fn: () => Promise<ToolResult> | ToolResult) => {
    if (other) throw new Error(`"${space.name}" isn’t the class shown. Use switch_class first to show it.`);
    return fn();
  };
  const tickThese = () => {
    const found = matchItems(metas, call.items);
    if (found.length) host.setTicked(found.map((m) => m.unit));
    const ticked = host.ticked();
    if (!ticked.length) throw new Error('No items given, and none are ticked.');
    return ticked;
  };

  switch (call.tool) {
    case 'switch_class': {
      await host.switchClass(space.id);
      return { text: `Now showing ${space.name}.`, activity: `Opened ${space.name}` };
    }

    case 'list_items': {
      const terms = words(call.text);
      const hits = metas.filter((m) => terms.every((t) => norm(`${listLine(m)}`).includes(t)));
      const lines = hits.slice(0, MAX_LIST).map(listLine);
      const more = hits.length > MAX_LIST ? `\n…and ${hits.length - MAX_LIST} more: narrow it with text.` : '';
      return {
        text: hits.length ? `${space.name}: ${hits.length} item${hits.length === 1 ? '' : 's'}${terms.length ? ` matching "${call.text}"` : ''}:\n${lines.join('\n')}${more}` : `No items in ${space.name}${terms.length ? ` match "${call.text}"` : ''}.`,
        activity: terms.length ? `Looked for “${call.text}” in ${space.name}’s items` : `Listed ${space.name}’s items`,
      };
    }

    case 'search': {
      const terms = words(call.text);
      if (!terms.length) throw new Error('Give the words to search for in text.');
      const found = await eachItem(metas, async (m) => {
        const t = await itemText(m);
        if (!t) return null;
        const lower = norm(t.text);
        if (!terms.every((w) => lower.includes(w))) return null;
        const count = terms.reduce((n, w) => n + lower.split(w).length - 1, 0);
        return { m, count, snip: snippet(t.text, terms) };
      });
      const hits = found.filter((x) => x !== null).sort((a, b) => b.count - a.count).slice(0, 15);
      return {
        text: hits.length ? hits.map((x) => `${listLine(x.m)} (${x.count} mentions): …${x.snip}…`).join('\n') : `No item in ${space.name} mentions all of "${call.text}".`,
        activity: `Searched ${space.name} for “${call.text}”`,
      };
    }

    case 'read_items': {
      const found = matchItems(metas, call.items).slice(0, MAX_READ);
      if (!found.length) throw new Error('Name the items to read.');
      let room = MAX_READ_CHARS;
      const parts: string[] = [];
      const images: BookImage[] = [];
      for (const m of found) {
        const t = await itemText(m);
        if (!t) {
          parts.push(`(${m.unit} couldn’t be read.)`);
          continue;
        }
        const cap = Math.min(MAX_ITEM_CHARS, Math.max(2000, room));
        const body = t.text.length > cap ? `${t.text.slice(0, cap)}\n[…the rest of ${m.unit} is cut off]` : t.text;
        room -= body.length;
        const anims = t.animations.length ? `Animations in ${m.unit} (for play_animation): ${t.animations.map((a, i) => `${i + 1}) ${a}`).join('; ')}\n` : '';
        parts.push(anims + body);
        images.push(...t.images.filter((img) => img.textChars < 400));
      }
      return { text: parts.join('\n\n'), images, activity: `Read ${names(found)}` };
    }

    case 'open_items':
      return visible(async () => {
        const found = matchItems(metas, call.items).slice(0, 4);
        if (!found.length) throw new Error('Name the items to open.');
        if (found.length === 1) await host.open(found[0]!.unit);
        else await host.compare(found.map((m) => m.unit));
        return { text: found.length === 1 ? `Opened ${found[0]!.unit}.` : `Showing ${names(found)} side by side.`, activity: found.length === 1 ? `Opened ${itemName(found[0]!)}` : `Put ${names(found)} side by side` };
      });

    case 'play_animation':
      return visible(async () => {
        const [m] = matchItems(metas, call.items.slice(0, 1));
        if (!m) throw new Error('Name the item with the animation.');
        const said = await host.playAnimation(m.unit, Math.max(1, call.number || 1));
        return { text: said, activity: `Played an animation in ${m.unit}` };
      });

    case 'grades': {
      const report = await gradesReport(space, call.text.trim());
      if (report === null) return { text: `${space.name} has no HuskyCT gradebook to read grades from.`, activity: 'Checked for grades' };
      if (!other) host.showGrades();
      return { text: report, activity: `Read your grades in ${space.name}` };
    }

    case 'tick_items':
      return visible(() => {
        const found = matchItems(metas, call.items);
        host.setTicked(found.map((m) => m.unit));
        return { text: found.length ? `Ticked ${names(found)}.` : 'Cleared the ticks.', activity: found.length ? `Ticked ${names(found)}` : 'Cleared the ticks' };
      });

    case 'make_cheat_sheet':
      return visible(() => {
        const ticked = tickThese();
        host.cheatSheet(call.text.trim(), call.number || 0);
        return { text: `Started making a cheat sheet of ${ticked.join(', ')} on screen. It takes a few minutes and shows when done; don’t wait for it.`, activity: `Started a cheat sheet of ${ticked.join(', ')}` };
      });

    case 'cheat_sheets': {
      const sheets = await listCheatSheets(space.id);
      if (!sheets.length) return { text: `${space.name} has no saved cheat sheets.`, activity: `Looked for ${space.name}’s cheat sheets` };
      if (!call.number) {
        return {
          text: `${space.name}'s saved cheat sheets, newest first:\n${sheets.map((s, i) => `${i + 1}. ${sheetLine(s)}`).join('\n')}`,
          activity: `Listed ${space.name}’s cheat sheets`,
        };
      }
      const s = pickSheet(sheets, call.number);
      return { text: sheetText(s), activity: `Read the cheat sheet “${s.sheet.title}”` };
    }

    case 'show_cheat_sheet': {
      const s = pickSheet(await listCheatSheets(space.id), call.number);
      return visible(() => {
        host.showCheatSheet(s.id);
        return { text: `Showing "${s.sheet.title}" on screen.`, activity: `Opened the cheat sheet “${s.sheet.title}”` };
      });
    }

    case 'summarize':
      return visible(() => {
        const ticked = tickThese();
        host.summarize();
        return { text: `Started writing study notes for ${ticked.join(', ')} on screen.`, activity: `Started summarizing ${ticked.join(', ')}` };
      });

    case 'generate_problems':
      return visible(() => {
        const ticked = tickThese();
        const n = [3, 5, 8].reduce((best, x) => (Math.abs(x - (call.number || 5)) < Math.abs(best - (call.number || 5)) ? x : best), 5);
        host.generate(n);
        return { text: `Started generating ${n} problems for ${ticked.join(', ')} on screen.`, activity: `Started ${n} new problems for ${ticked.join(', ')}` };
      });

    case 'practice':
      return visible(() => {
        const ticked = tickThese();
        host.practice();
        return { text: `Started a practice session on ${ticked.join(', ')}.`, activity: `Started practice on ${ticked.join(', ')}` };
      });
  }
}

/** What the assistant is told about the screen before each step. */
export async function screenState(host: AgentHost): Promise<string> {
  const spaces = await listSpaces();
  const current = host.currentClass();
  const lines = [`Classes: ${spaces.map((s) => s.name).join('; ') || '(none)'}.`];
  if (current) {
    lines.push(`Shown now: the class ${current.name}.`);
    const open = host.openItem();
    if (open) {
      const m = (await listUnits(current.id)).find((u) => u.unit === open);
      lines.push(`Open in the viewer: ${m ? listLine(m) : open}.`);
    }
    const ticked = host.ticked();
    if (ticked.length) lines.push(`Ticked in the library: ${ticked.join(', ')}.`);
  }
  return lines.join('\n');
}
