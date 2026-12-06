// Where each kind of data goes in Pluset's data folder (<vault>/Pluset/):
//
//   classes/<class>/class.json                 the class: name, sources
//   classes/<class>/units/<unit>.meta.json     a unit's listing details (small, read to list units)
//   classes/<class>/units/<unit>.json          the unit's content
//   classes/<class>/assets/<id>.<ext>          its images (slides, figures)
//   classes/<class>/progress.json              practice history
//   classes/<class>/problems/<unit>.json       generated problems, per unit
//   classes/<class>/summaries/<unit>.json      summaries, per unit (every detail level)
//   classes/<class>/cheatsheets/<id>.json      cheat sheets
//
// Settings for one computer (AI provider and key, the class open now) are not kept here: the
// vault may be synced or shared, and an API key shouldn't travel with it.

/** Characters kept as they are in file names; everything else becomes %XX (UTF-8). */
const SAFE = /[A-Za-z0-9 _.,()+=@#&!'[\]{}~-]/;
/** Names Windows won't create, whatever the extension. */
const RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|$)/i;

const pct = (s: string) =>
  [...new TextEncoder().encode(s)].map((b) => `%${b.toString(16).toUpperCase().padStart(2, '0')}`).join('');

/**
 * File systems on Windows, macOS and iOS ignore case, so labels that differ only in case would
 * share a file: uniqueLabel (storage.ts) keeps a class's labels apart ignoring case.
 *
 * A label (unit "8.5", "Lecture 4.pdf", a class ID) as a file name that's valid on Windows, macOS,
 * Linux, iOS and Android, readable, and reversible with decodeName. Never starts with a dot
 * (hidden files are skipped by sync tools) and never ends with a dot or space (Windows drops them).
 */
export function encodeName(label: string): string {
  let out = '';
  for (const ch of label) out += SAFE.test(ch) && ch !== '%' ? ch : pct(ch);
  if (!out) throw new Error('A file name can’t be empty.');
  if (out.startsWith('.')) out = `%2E${out.slice(1)}`;
  if (/[. ]$/.test(out)) out = `${out.slice(0, -1)}${pct(out.slice(-1))}`;
  if (RESERVED.test(out)) out = `${pct(out[0]!)}${out.slice(1)}`;
  return out;
}

export function decodeName(name: string): string {
  try {
    return decodeURIComponent(name);
  } catch {
    return name;
  }
}

const cls = (space: string) => `classes/${encodeName(space)}`;

/** A unit's file name stem: a label ending in ".meta" gets its dot encoded, so unit "x.meta" can't clash with unit "x"'s meta file. */
const unitName = (unit: string) => encodeName(unit).replace(/\.(meta)$/i, '%2E$1');

export const paths = {
  classes: 'classes',
  classDir: cls,
  classFile: (space: string) => `${cls(space)}/class.json`,
  unitsDir: (space: string) => `${cls(space)}/units`,
  unitMeta: (space: string, unit: string) => `${cls(space)}/units/${unitName(unit)}.meta.json`,
  unitContent: (space: string, unit: string) => `${cls(space)}/units/${unitName(unit)}.json`,
  assetsDir: (space: string) => `${cls(space)}/assets`,
  asset: (space: string, file: string) => `${cls(space)}/assets/${encodeName(file)}`,
  progress: (space: string) => `${cls(space)}/progress.json`,
  problemsDir: (space: string) => `${cls(space)}/problems`,
  problems: (space: string, unit: string) => `${cls(space)}/problems/${unitName(unit)}.json`,
  summariesDir: (space: string) => `${cls(space)}/summaries`,
  summaries: (space: string, unit: string) => `${cls(space)}/summaries/${unitName(unit)}.json`,
  cheatSheetsDir: (space: string) => `${cls(space)}/cheatsheets`,
  cheatSheet: (space: string, id: string) => `${cls(space)}/cheatsheets/${encodeName(id)}.json`,
};

/** The unit label a units/ file name belongs to, and whether it's the meta file; null for other files. */
export function unitFromFile(name: string): { unit: string; meta: boolean } | null {
  if (name.endsWith('.meta.json')) return { unit: decodeName(name.slice(0, -'.meta.json'.length)), meta: true };
  if (name.endsWith('.json')) return { unit: decodeName(name.slice(0, -'.json'.length)), meta: false };
  return null;
}
