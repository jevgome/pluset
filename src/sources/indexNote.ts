// A class's index note: a markdown note (a "map of content") that links to every note
// of the class. The folder source syncs only the notes it links to, in the order they
// appear, optionally only the links under some of its headings. A link to a heading
// ([[Note#Heading]]) brings in just that part of the note.

export interface IndexLink {
  /** Link target as written, without the #heading part ("Week 1/Bernoulli", "Bernoulli.md"). */
  target: string;
  /** Heading inside the target note, if the link points at one. */
  heading: string | null;
  /** Headings of the index note this link sits under, outermost first. */
  under: string[];
  /** A linked document (PDF, PowerPoint, Word) rather than a note. */
  file: boolean;
}

export interface IndexHeading {
  /** "Unit 1 › Week 2": the heading and the headings it sits under. */
  path: string;
  level: number;
  /** Links directly or indirectly under it. */
  links: number;
}

export const HEADING_SEP = ' › ';

const NOTE_LIKE = /(^|\/)[^/.]+$|\.(md|markdown)$/i; // no extension, or a markdown file
/** Documents an index may link to besides notes; they're imported like files added by hand. */
export const DOC_EXT = /\.(pdf|pptx|docx)$/i;
const plainHeading = (s: string) =>
  s
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2')
    .replace(/\[\[([^\]]+)\]\]/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[*_`~=]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

function decode(s: string): string {
  try {
    return decodeURI(s);
  } catch {
    return s;
  }
}

/** Splits "Note#Heading" / "Note#^block" into the note and the heading (blocks count as the whole note). */
function splitTarget(raw: string): { target: string; heading: string | null } {
  const i = raw.indexOf('#');
  if (i < 0) return { target: raw.trim(), heading: null };
  const target = raw.slice(0, i).trim();
  const rest = raw.slice(i + 1);
  if (rest.startsWith('^')) return { target, heading: null };
  // Obsidian nests headings as Note#A#B; the last one is the section.
  const heading = rest.split('#').filter(Boolean).pop()?.trim() || null;
  return { target, heading };
}

/** The links of an index note, and its headings (for choosing which parts belong to the class). */
export function parseIndexNote(md: string): { links: IndexLink[]; headings: IndexHeading[] } {
  const lines = md
    .replace(/\r\n?/g, '\n')
    .replace(/^---\n[\s\S]*?\n---\n/, (m) => m.replace(/[^\n]/g, ''))
    .replace(/```[\s\S]*?```|~~~[\s\S]*?~~~/g, (m) => m.replace(/[^\n]/g, ''))
    .replace(/%%[\s\S]*?%%/g, (m) => m.replace(/[^\n]/g, ''))
    .split('\n');
  const links: IndexLink[] = [];
  const headings: IndexHeading[] = [];
  const stack: { level: number; text: string }[] = [];
  const seen = new Set<string>();

  for (const line of lines) {
    const h = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (h) {
      const level = h[1]!.length;
      while (stack.length && stack[stack.length - 1]!.level >= level) stack.pop();
      stack.push({ level, text: plainHeading(h[2]!) });
      headings.push({ path: stack.map((s) => s.text).join(HEADING_SEP), level, links: 0 });
      continue;
    }
    const text = line.replace(/`[^`\n]+`/g, '');
    const found: { at: number; raw: string }[] = [];
    for (const m of text.matchAll(/!?\[\[([^\]|]+?)(?:\|[^\]]*)?\]\]/g)) found.push({ at: m.index!, raw: m[1]! });
    for (const m of text.matchAll(/(?<!!)\[[^\]]*\]\((?:<([^>]+)>|([^)]+?))(?:\s+"[^"]*")?\)/g)) {
      const href = (m[1] ?? m[2]!).trim(); // spaces allowed, as Obsidian does
      if (/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('#')) continue; // web and app links
      found.push({ at: m.index!, raw: decode(href) });
    }
    found.sort((a, b) => a.at - b.at);
    for (const f of found) {
      const split = splitTarget(f.raw);
      const target = split.target;
      const file = DOC_EXT.test(target);
      if (!target || (!file && !NOTE_LIKE.test(target))) continue; // pictures and other files
      const heading = file ? null : split.heading; // a PDF's #page=3 still means the whole PDF
      const key = `${target.toLowerCase().replace(/\.(md|markdown)$/i, '')}#${heading?.toLowerCase() ?? ''}`;
      if (seen.has(key)) continue;
      seen.add(key);
      links.push({ target, heading, under: stack.map((s) => s.text), file });
    }
  }
  for (const hd of headings) hd.links = links.filter((l) => l.under.join(HEADING_SEP) === hd.path || l.under.join(HEADING_SEP).startsWith(hd.path + HEADING_SEP)).length;
  return { links, headings };
}

/**
 * The links under any of `sections`; all links when none are chosen. A section is a
 * heading path (its links and everything under it), or "=" + a path (only the links
 * directly under that heading, not its sub-headings).
 */
export function linksInSections(links: IndexLink[], sections: string[] | undefined): IndexLink[] {
  if (!sections?.length) return links;
  return links.filter((l) => {
    const p = l.under.join(HEADING_SEP);
    return sections.some((s) => (s.startsWith('=') ? p === s.slice(1) : p === s || p.startsWith(s + HEADING_SEP)));
  });
}

/**
 * The note a link means, the way Obsidian finds it: a path relative to the linking
 * note, a path from the vault's top, or else the note with that name anywhere
 * (nearest first). ".md" may be left off. Case is ignored if nothing matches exactly.
 */
export function resolveNotePath(fromPath: string, target: string, notePaths: string[]): string | null {
  const t = target.replace(/\\/g, '/').replace(/^\/+/, '');
  const withExt = /\.(md|markdown)$/i.test(t) ? [t] : [`${t}.md`, `${t}.markdown`];
  const fromDir = fromPath.includes('/') ? fromPath.slice(0, fromPath.lastIndexOf('/')) : '';
  const join = (dir: string, rel: string) => {
    const parts = dir ? dir.split('/') : [];
    for (const seg of rel.split('/')) {
      if (seg === '..') {
        if (!parts.length) return null;
        parts.pop();
      } else if (seg && seg !== '.') parts.push(seg);
    }
    return parts.join('/');
  };
  const want = withExt.flatMap((w) => [join(fromDir, w), join('', w)]).filter((p): p is string => !!p);
  const set = new Set(notePaths);
  for (const p of want) if (set.has(p)) return p;
  const lower = new Map(notePaths.map((p) => [p.toLowerCase(), p]));
  for (const p of want) if (lower.has(p.toLowerCase())) return lower.get(p.toLowerCase())!;
  const names = withExt.map((w) => (w.split('/').pop() ?? '').toLowerCase());
  const byName = notePaths.filter((p) => names.includes((p.split('/').pop() ?? '').toLowerCase()));
  byName.sort((a, b) => Number(!b.startsWith(fromDir)) - Number(!a.startsWith(fromDir)) || a.length - b.length);
  return byName[0] ?? null;
}

/** The part of a note under `heading` (to the next heading of the same or a higher level), or null if it has no such heading. */
export function noteSection(md: string, heading: string): string | null {
  const lines = md.replace(/\r\n?/g, '\n').split('\n');
  const want = plainHeading(heading).toLowerCase();
  let inCode = false;
  let start = -1;
  let level = 0;
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*(```|~~~)/.test(lines[i]!)) inCode = !inCode;
    if (inCode) continue;
    const h = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(lines[i]!);
    if (!h) continue;
    if (start < 0) {
      if (plainHeading(h[2]!).toLowerCase() === want) {
        start = i;
        level = h[1]!.length;
      }
    } else if (h[1]!.length <= level) return lines.slice(start, i).join('\n');
  }
  return start < 0 ? null : lines.slice(start).join('\n');
}

/** Documents (PDF, PowerPoint, Word) a note embeds: ![[Lecture 4.pdf]] or ![slides](Lecture 4.pdf). In order, once each. */
export function embeddedDocs(md: string): string[] {
  const text = md.replace(/```[\s\S]*?```|~~~[\s\S]*?~~~|`[^`\n]+`|%%[\s\S]*?%%/g, '');
  const found: { at: number; target: string }[] = [];
  for (const m of text.matchAll(/!\[\[([^\]|#]+)[^\]]*\]\]/g)) found.push({ at: m.index!, target: m[1]!.trim() });
  for (const m of text.matchAll(/!\[[^\]]*\]\((?:<([^>]+)>|([^)]+?))(?:\s+"[^"]*")?\)/g)) found.push({ at: m.index!, target: decode((m[1] ?? m[2]!).trim()).split('#')[0]! });
  return [...new Set(found.sort((a, b) => a.at - b.at).map((f) => f.target).filter((t) => DOC_EXT.test(t) && !/^[a-z][a-z0-9+.-]*:/i.test(t)))];
}
