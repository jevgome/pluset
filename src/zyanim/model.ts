// zyBooks' animations, as their authoring tool (zyAnimator) saves them: objects (text, boxes,
// images, triangles) placed in pixels, then steps of instructions (fade, move, resize, rotate,
// recolour) that run one after another or together. Read here into plain data, and played back
// by working out every object's look at any moment of any step: no AI, nothing guessed from
// the description.

/* ---------- Reading the XML ---------- */

interface XmlNode {
  tag: string;
  attrs: Record<string, string>;
  children: XmlNode[];
  text: string;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' };

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

/** A forgiving XML reader (zyAnimator's XML has HTML entities such as &nbsp; that strict parsers refuse). */
export function parseXml(src: string): XmlNode {
  const root: XmlNode = { tag: '#root', attrs: {}, children: [], text: '' };
  const stack = [root];
  const re = /<(\/?)([A-Za-z_][\w:.-]*)((?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|<!--[\s\S]*?-->|<\?[\s\S]*?\?>/g;
  let last = 0;
  for (const m of src.matchAll(re)) {
    const top = stack.at(-1)!;
    top.text += decodeEntities(src.slice(last, m.index));
    last = m.index! + m[0].length;
    if (!m[2]) continue; // a comment or declaration
    if (m[1]) {
      // A closing tag: close up to the matching open one.
      const at = stack.map((n) => n.tag).lastIndexOf(m[2]);
      if (at > 0) stack.length = at;
      continue;
    }
    const attrs: Record<string, string> = {};
    for (const a of m[3]!.matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) attrs[a[1]!] = decodeEntities(a[2] ?? a[3] ?? '');
    const node: XmlNode = { tag: m[2], attrs, children: [], text: '' };
    top.children.push(node);
    if (!m[4]) stack.push(node);
  }
  stack.at(-1)!.text += decodeEntities(src.slice(last));
  return root;
}

const find = (n: XmlNode, tag: string): XmlNode | undefined => {
  for (const c of n.children) {
    if (c.tag === tag) return c;
    const deep = find(c, tag);
    if (deep) return deep;
  }
  return undefined;
};

/* ---------- The animation ---------- */

export type ZyObjectType = 'text' | 'box' | 'image' | 'triangle';

/** How an object looks at a moment: what the instructions change. */
export interface ZyLook {
  /** 0–1. */
  opacity: number;
  top: number;
  left: number;
  /** null: as wide (or tall) as its content. */
  width: number | null;
  height: number | null;
  /** Clockwise, in degrees. */
  deg: number;
  background: string | null;
  border: string | null;
}

export interface ZyObject {
  id: string;
  type: ZyObjectType;
  name: string;
  /** Its other style attributes as written (font, padding, border, alignment …). */
  style: Record<string, string>;
  /** Text objects: their text (HTML and \( TeX \)). */
  text: string;
  /** Image objects: the picture's id. */
  imageId: string | null;
  start: ZyLook;
}

export type ZyChange = 'fade' | 'move' | 'resize' | 'rotate' | 'background' | 'border';

export interface ZyInstruction {
  change: ZyChange;
  object: string;
  /** What it changes to. */
  to: Partial<ZyLook>;
  easing: 'swing' | 'linear';
  /** Seconds after the step starts. */
  start: number;
  end: number;
}

export interface ZyStep {
  caption: string;
  instructions: ZyInstruction[];
  /** Seconds until its last instruction has finished. */
  duration: number;
}

export interface ZyAnimation {
  caption: string;
  width: number;
  height: number;
  objects: ZyObject[];
  steps: ZyStep[];
}

/**
 * How long each kind of change takes, in seconds. zyAnimator's XML doesn't say (its player
 * decides); these match how its animations play.
 */
export const DURATIONS: Record<ZyChange, number> = { fade: 0.6, move: 1, resize: 1, rotate: 1, background: 0.6, border: 0.6 };

/** Sizes zyAnimator leaves out of the XML when an object keeps its default. */
export const DEFAULTS = { boxWidth: 100, boxHeight: 25, triangle: 12, fontSize: 14 };

const px = (v: string | undefined): number | null => {
  if (v === undefined || v === '') return null;
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : null;
};

/** zyAnimator's named colours ("zyAnimator-white") as CSS. */
export function zyColor(v: string | undefined): string | null {
  if (!v) return null;
  // The names used in zyBooks' animations; any other is tried as a CSS colour name.
  const named: Record<string, string> = {
    'zyAnimator-white': 'rgb(255, 255, 255)',
    'zyAnimator-black': 'rgb(51, 51, 51)',
    'zyAnimator-purple': 'rgb(102, 51, 153)',
  };
  if (named[v]) return named[v];
  if (v.startsWith('zyAnimator-')) return v.slice('zyAnimator-'.length);
  return v;
}

/** Attributes that are the object's look (kept in `start`), not its style. */
const LOOK_ATTRS = new Set(['objNum', 'objType', 'objName', 'top', 'left', 'opacity', 'width', 'height', 'transformDeg', 'background-color', 'border-color']);

function readObject(n: XmlNode): ZyObject | null {
  const a = n.attrs;
  const type = a.objType as ZyObjectType;
  if (!['text', 'box', 'image', 'triangle'].includes(type) || !a.objNum) return null;
  const style: Record<string, string> = {};
  for (const [k, v] of Object.entries(a)) if (!LOOK_ATTRS.has(k)) style[k] = v;
  const opacity = px(a.opacity);
  const textNode = n.children.find((c) => c.tag === 'text');
  return {
    id: a.objNum,
    type,
    name: a.objName ?? '',
    style,
    text: textNode ? textNode.text : '',
    imageId: type === 'image' ? a.googleDriveFileID || null : null,
    start: {
      opacity: opacity === null ? 1 : Math.min(1, Math.max(0, opacity / 100)),
      top: px(a.top) ?? 0,
      left: px(a.left) ?? 0,
      width: px(a.width) ?? (type === 'box' ? DEFAULTS.boxWidth : null),
      height: px(a.height) ?? (type === 'box' ? DEFAULTS.boxHeight : null),
      deg: px(a.transformDeg) ?? 0,
      background: zyColor(a['background-color']),
      border: zyColor(a['border-color']),
    },
  };
}

function readInstruction(a: Record<string, string>): Omit<ZyInstruction, 'start' | 'end'> | null {
  const object = a.objNum;
  if (!object) return null;
  const easing = a.easing === 'linear' ? 'linear' : 'swing';
  switch (a.instrType) {
    case 'fade':
      return { change: 'fade', object, easing: 'swing', to: { opacity: Math.min(1, Math.max(0, (px(a.opacity) ?? 100) / 100)) } };
    case 'move':
      return { change: 'move', object, easing, to: { top: px(a.top) ?? 0, left: px(a.left) ?? 0 } };
    case 'resize':
      return { change: 'resize', object, easing, to: { ...(px(a.width) !== null ? { width: px(a.width)! } : {}), ...(px(a.height) !== null ? { height: px(a.height)! } : {}) } };
    case 'rotate':
      return { change: 'rotate', object, easing, to: { deg: px(a.transformDeg) ?? 0 } };
    case 'background-color':
      return { change: 'background', object, easing: 'linear', to: { background: zyColor(a['background-color']) } };
    case 'border-color':
      return { change: 'border', object, easing: 'linear', to: { border: zyColor(a['border-color']) } };
    default:
      return null;
  }
}

/**
 * When each instruction runs. timeLabel "-": together with the one before it; a number: that many
 * seconds after everything before it has finished ("0": straight after).
 */
function schedule(list: { instr: Omit<ZyInstruction, 'start' | 'end'>; time: string }[]): { instructions: ZyInstruction[]; duration: number } {
  const instructions: ZyInstruction[] = [];
  let prevStart = 0;
  let finished = 0;
  for (const { instr, time } of list) {
    const start = time === '-' && instructions.length ? prevStart : finished + (time === '-' ? 0 : Math.max(0, parseFloat(time) || 0));
    const end = start + DURATIONS[instr.change];
    instructions.push({ ...instr, start, end });
    prevStart = start;
    finished = Math.max(finished, end);
  }
  return { instructions, duration: finished };
}

/** An animation read from zyAnimator's XML (throws if it has nothing to show). */
export function parseZyAnimation(xml: string): ZyAnimation {
  const root = find(parseXml(xml), 'zyAnimator');
  if (!root) throw new Error('not a zyAnimator animation');
  const objects = (find(root, 'zyObjects')?.children ?? []).filter((c) => c.tag === 'zyObject').map(readObject).filter((o): o is ZyObject => o !== null);
  const known = new Set(objects.map((o) => o.id));
  const steps: ZyStep[] = [];
  let current: { caption: string; list: { instr: Omit<ZyInstruction, 'start' | 'end'>; time: string }[] } | null = null;
  const close = () => {
    if (current) steps.push({ caption: current.caption, ...schedule(current.list) });
  };
  for (const n of (find(root, 'zyInstructions')?.children ?? []).filter((c) => c.tag === 'zyInstruction')) {
    const type = n.attrs.instrType;
    if (type === 'step1' || type === 'step') {
      close();
      current = { caption: (n.children.find((c) => c.tag === 'text')?.text ?? '').trim(), list: [] };
      continue;
    }
    if (type === 'startStep') break; // the end of the steps
    const instr = readInstruction(n.attrs);
    if (!instr || !known.has(instr.object)) continue;
    current ??= { caption: '', list: [] };
    current.list.push({ instr, time: n.attrs.timeLabel ?? '0' });
  }
  close();
  if (!objects.length) throw new Error('the animation has no objects');
  return { caption: root.attrs.caption ?? '', width: px(root.attrs.width) ?? 600, height: px(root.attrs.height) ?? 300, objects, steps };
}

/* ---------- Playing it ---------- */

/** jQuery's easings, which zyAnimator uses. */
const EASE = { swing: (p: number) => 0.5 - Math.cos(p * Math.PI) / 2, linear: (p: number) => p };

const mixColor = (a: string | null, b: string | null, t: number): string | null => {
  if (t >= 1 || a === b) return b;
  if (t <= 0) return a;
  const from = a ?? 'transparent';
  const to = b ?? 'transparent';
  return `color-mix(in srgb, ${from} ${Math.round((1 - t) * 100)}%, ${to})`;
};

function apply(look: ZyLook, instr: ZyInstruction, p: number): ZyLook {
  const e = EASE[instr.easing](Math.min(1, Math.max(0, p)));
  const next = { ...look };
  const num = (k: 'opacity' | 'top' | 'left' | 'deg') => {
    const to = instr.to[k];
    if (to !== undefined) next[k] = look[k] + (to - look[k]) * e;
  };
  const size = (k: 'width' | 'height') => {
    const to = instr.to[k];
    if (to !== undefined && to !== null) next[k] = look[k] === null ? (e >= 1 ? to : look[k]) : look[k]! + (to - look[k]!) * e;
  };
  num('opacity');
  num('top');
  num('left');
  num('deg');
  size('width');
  size('height');
  if ('background' in instr.to) next.background = mixColor(look.background, instr.to.background ?? null, e);
  if ('border' in instr.to) next.border = mixColor(look.border, instr.to.border ?? null, e);
  return next;
}

/** Looks of every object at the end of each step (index 0: before the first). */
export function stepLooks(anim: ZyAnimation): Map<string, ZyLook>[] {
  const out = [new Map(anim.objects.map((o) => [o.id, o.start]))];
  for (const step of anim.steps) {
    const looks = new Map(out.at(-1)!);
    for (const i of step.instructions) looks.set(i.object, apply(looks.get(i.object)!, i, 1));
    out.push(looks);
  }
  return out;
}

/** Every object's look `elapsed` seconds into step k (Infinity: when it has finished). */
export function looksAt(anim: ZyAnimation, ends: Map<string, ZyLook>[], k: number, elapsed: number): Map<string, ZyLook> {
  if (k === 0 || elapsed >= (anim.steps[k - 1]?.duration ?? 0)) return ends[k]!;
  const looks = new Map(ends[k - 1]!);
  // In order: each starts from what the ones before it left.
  for (const i of anim.steps[k - 1]!.instructions) {
    if (elapsed <= i.start) continue;
    const p = i.end > i.start ? (elapsed - i.start) / (i.end - i.start) : 1;
    looks.set(i.object, apply(looks.get(i.object)!, i, p));
  }
  return looks;
}
