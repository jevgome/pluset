// The kinds of object a scene can hold. Each says which fields it takes (checked before drawing),
// one line about it for the model's instructions, and the primitives it is drawn with. A new kind
// of object (a subject's own parts) is one more entry here: the format, checking, animation,
// player and instructions pick it up from this table.

import type { Env } from './expr';
import { bbox, center, length, type P, type PathPrim, type Prim, type TextPrim } from './shapes';

/**
 * What a field holds. num: a number or an expression; pt: [x, y]; ptref: [x, y] or another
 * object's id (its centre; lines stop at its edge); pts: a list of points; along: an object's id
 * or a list of points; range: [from, to]; text: words, with \( TeX \) and [[expr]]; fn:x / fn:t:
 * an expression in x (or t); grid: a list, or a list of rows.
 */
export type FieldKind =
  | 'num' | 'pt' | 'ptref' | 'pts' | 'along' | 'range' | 'text' | 'texts' | 'color' | 'colors' | 'bool' | 'nums' | 'grid'
  | 'fn:x' | 'fn:t' | `enum:${string}`;

/** A scene object as written: its id, its type and its fields. */
export type Obj = { id: string; type: string; [field: string]: unknown };

/** What an object's drawing needs: its fields' values in the current scene, other objects, and the pixel grid. */
export interface Ctx {
  env: Env;
  num(v: unknown, fallback?: number): number;
  /** A point, or the centre of the object an id names. */
  pt(v: unknown, fallback?: P): P;
  /** A line's end: a point, or where the line toward `toward` meets the edge of the object an id names. */
  end(v: unknown, toward: P): P;
  pts(v: unknown): P[];
  text(v: unknown): string;
  /** A colour as CSS (null for "none"). */
  color(v: unknown, fallback: string | null): string | null;
  /** An expression in one variable as a function. */
  fn(src: unknown, variable: string): (x: number) => number;
  /** The primitives of another object (null if there is none of that id). */
  ref(id: string): Prim[] | null;
  toPx(p: P): P;
  fromPx(p: P): P;
  /** The part of the scene shown. */
  view: { x0: number; y0: number; x1: number; y1: number };
}

export interface ObjectType {
  /** One line for the model's instructions: what it is and what its fields mean. */
  doc: string;
  fields: Record<string, FieldKind>;
  required: string[];
  resolve(o: Obj, c: Ctx): Prim[];
}

/** Fields every object takes. */
export const COMMON_FIELDS: Record<string, FieldKind> = {
  color: 'color',
  fill: 'color',
  fillOpacity: 'num',
  width: 'num',
  dash: 'bool',
  opacity: 'num',
  label: 'text',
  labelPos: 'enum:above|below|left|right|center',
  labelColor: 'color',
  labelSize: 'num',
  hidden: 'bool',
};

export const COMMON_DOC =
  'Any object: color (line/text colour), fill (inside colour), fillOpacity (0–1, default 0.25), width (line width in px, default 2), dash (true for dashed), opacity (0–1), label (text placed by labelPos: above|below|left|right|center), labelColor, labelSize (px), hidden (true: starts hidden).';

/** Colours by name: they follow the light or dark theme. */
export const COLORS = ['fg', 'muted', 'bg', 'blue', 'red', 'green', 'orange', 'purple', 'teal', 'yellow', 'pink', 'gray'] as const;

export const isColor = (v: unknown) => typeof v === 'string' && ((COLORS as readonly string[]).includes(v) || v === 'none' || /^#[0-9a-f]{3}([0-9a-f]{3})?$/i.test(v));

export const colorCss = (v: string): string | null => (v === 'none' ? null : v.startsWith('#') ? v : `var(--sc-${v})`);

/* ---------- Helpers for drawing ---------- */

const base = { opacity: 1, hl: 0, hlColor: colorCss('orange')! };

export function path(c: Ctx, o: Obj, key: string, pts: P[], opts: Partial<PathPrim> = {}): PathPrim {
  return {
    ...base,
    kind: 'path',
    key,
    pts,
    closed: false,
    stroke: c.color(o.color, colorCss('fg')),
    fill: null,
    fillOpacity: c.num(o.fillOpacity, 0.25),
    width: c.num(o.width, 2),
    dash: o.dash === true,
    arrowStart: false,
    arrowEnd: false,
    reveal: 1,
    opacity: c.num(o.opacity, 1),
    ...opts,
  };
}

export function text(c: Ctx, key: string, at: P, words: string, opts: Partial<TextPrim> = {}): TextPrim {
  return { ...base, kind: 'text', key, at, dx: 0, dy: 0, text: words, size: 14, color: colorCss('fg')!, anchor: 'middle', baseline: 'middle', ...opts };
}

const PLACE: Record<string, Pick<TextPrim, 'dx' | 'dy' | 'anchor' | 'baseline'>> = {
  above: { dx: 0, dy: -7, anchor: 'middle', baseline: 'bottom' },
  below: { dx: 0, dy: 7, anchor: 'middle', baseline: 'top' },
  left: { dx: -8, dy: 0, anchor: 'end', baseline: 'middle' },
  right: { dx: 8, dy: 0, anchor: 'start', baseline: 'middle' },
  center: { dx: 0, dy: 0, anchor: 'middle', baseline: 'middle' },
};

/** The object's label, beside (or inside) what it is drawn with. */
function labelFor(o: Obj, c: Ctx, prims: Prim[], fallback: keyof typeof PLACE, at?: P): TextPrim[] {
  const words = c.text(o.label);
  if (!words) return [];
  const pos = (typeof o.labelPos === 'string' && o.labelPos in PLACE ? o.labelPos : fallback) as keyof typeof PLACE;
  const b = bbox(prims);
  let p: P = at ?? (b ? [(b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2] : [0, 0]);
  if (!at && b) {
    if (pos === 'above') p = [p[0], b.y1];
    if (pos === 'below') p = [p[0], b.y0];
    if (pos === 'left') p = [b.x0, p[1]];
    if (pos === 'right') p = [b.x1, p[1]];
  }
  const color = c.color(o.labelColor, null) ?? (o.color && o.color !== 'fg' && o.color !== 'none' ? c.color(o.color, null) : null) ?? colorCss('fg')!;
  return [text(c, 'label', p, words, { ...PLACE[pos]!, size: c.num(o.labelSize, 14), color })];
}

const ARROW = 'enum:none|end|start|both' as const;
const arrows = (v: unknown, fallback: string) => {
  const a = typeof v === 'string' ? v : fallback;
  return { arrowStart: a === 'start' || a === 'both', arrowEnd: a === 'end' || a === 'both' };
};

/** A smooth curve through points (Catmull–Rom). */
function smooth(pts: P[], closed: boolean): P[] {
  if (pts.length < 3) return pts;
  const n = pts.length;
  const get = (i: number) => (closed ? pts[(i + n) % n]! : pts[Math.max(0, Math.min(n - 1, i))]!);
  const out: P[] = [];
  const segs = closed ? n : n - 1;
  for (let i = 0; i < segs; i++) {
    const [p0, p1, p2, p3] = [get(i - 1), get(i), get(i + 1), get(i + 2)];
    for (let k = 0; k < 12; k++) {
      const t = k / 12;
      const t2 = t * t;
      const t3 = t2 * t;
      out.push([0, 1].map((j) => 0.5 * (2 * p1[j]! + (-p0[j]! + p2[j]!) * t + (2 * p0[j]! - 5 * p1[j]! + 4 * p2[j]! - p3[j]!) * t2 + (-p0[j]! + 3 * p1[j]! - 3 * p2[j]! + p3[j]!) * t3)) as P);
    }
  }
  if (!closed) out.push(pts[n - 1]!);
  return out;
}

/** "Nice" tick spacing: 1, 2 or 5 × a power of ten, about `target` ticks over `span`. */
export function niceStep(span: number, target = 6): number {
  const raw = Math.abs(span) / target || 1;
  const p = 10 ** Math.floor(Math.log10(raw));
  const m = raw / p;
  return (m < 1.5 ? 1 : m < 3.5 ? 2 : m < 7.5 ? 5 : 10) * p;
}

/** Samples of y = f(x) over [a, b], split where the curve leaves the view or isn't defined. */
function sampleRuns(c: Ctx, f: (v: number) => P, a: number, b: number, n: number): P[][] {
  const runs: P[][] = [];
  let run: P[] = [];
  const h = c.view.y1 - c.view.y0;
  const w = c.view.x1 - c.view.x0;
  for (let i = 0; i <= n; i++) {
    const p = f(a + ((b - a) * i) / n);
    const ok = Number.isFinite(p[0]) && Number.isFinite(p[1]) && p[1] < c.view.y1 + 2 * h && p[1] > c.view.y0 - 2 * h && p[0] < c.view.x1 + 2 * w && p[0] > c.view.x0 - 2 * w;
    if (ok) run.push(p);
    else if (run.length) {
      runs.push(run);
      run = [];
    }
  }
  if (run.length) runs.push(run);
  return runs.filter((r) => r.length > 1);
}

const circlePts = (c: Ctx, at: P, r: number, from = 0, to = 360, n = 72): P[] => {
  const pts: P[] = [];
  const steps = Math.max(8, Math.round((n * Math.abs(to - from)) / 360));
  for (let i = 0; i <= steps; i++) {
    const a = ((from + ((to - from) * i) / steps) * Math.PI) / 180;
    pts.push([at[0] + r * Math.cos(a), at[1] + r * Math.sin(a)]);
  }
  return pts;
};

const pxDir = (c: Ctx, a: P, b: P): P => {
  const [ax, ay] = c.toPx(a);
  const [bx, by] = c.toPx(b);
  const d = Math.hypot(bx - ax, by - ay) || 1;
  return [(bx - ax) / d, (by - ay) / d];
};

/** The cell grid's rows (a flat list is one row). */
export const gridRows = (v: unknown): unknown[][] => (Array.isArray(v) ? (v.length && v.every(Array.isArray) ? (v as unknown[][]) : [v]) : []);

/* ---------- The objects ---------- */

const line = (defaultArrow: string): ObjectType => ({
  doc: `from, to: points or object ids (it stops at their edge; "grid[r,c]" for one cell of a grid); arrow: none|end|start|both (default ${defaultArrow}).`,
  fields: { from: 'ptref', to: 'ptref', arrow: ARROW },
  required: ['from', 'to'],
  resolve(o, c) {
    const a0 = c.pt(o.from);
    const b0 = c.pt(o.to);
    const a = c.end(o.from, b0);
    const b = c.end(o.to, a0);
    const shape = path(c, o, 'shape', [a, b], arrows(o.arrow, defaultArrow));
    // Labels sit to the left of the direction of travel, so a line can be labelled on either side.
    const words = c.text(o.label);
    if (!words) return [shape];
    const [ux, uy] = pxDir(c, a, b);
    const side = o.labelPos === 'below' || o.labelPos === 'right' ? -1 : 1;
    const nx = uy * side;
    const ny = -ux * side;
    const mid: P = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    const t = text(c, 'label', mid, words, {
      dx: nx * 10,
      dy: ny * 10,
      anchor: Math.abs(nx) < 0.35 ? 'middle' : nx > 0 ? 'start' : 'end',
      baseline: Math.abs(ny) < 0.35 ? 'middle' : ny > 0 ? 'top' : 'bottom',
      size: c.num(o.labelSize, 14),
      color: c.color(o.labelColor, null) ?? shape.stroke ?? colorCss('fg')!,
    });
    return [shape, t];
  },
});

export const OBJECT_TYPES: Record<string, ObjectType> = {
  point: {
    doc: 'A dot. at: [x, y]; size: radius in px (default 4.5). Label default above.',
    fields: { at: 'ptref', size: 'num' },
    required: ['at'],
    resolve(o, c) {
      const at = c.pt(o.at);
      const dot = { ...base, kind: 'dot' as const, key: 'shape', at, r: c.num(o.size, 4.5), fill: c.color(o.color, colorCss('fg'))!, opacity: c.num(o.opacity, 1) };
      return [dot, ...labelFor(o, c, [dot], 'above', at).map((t) => ({ ...t, dy: t.dy - (t.baseline === 'bottom' ? dot.r : 0) }))];
    },
  },
  line: line('none'),
  arrow: line('end'),
  polyline: {
    doc: 'A path through points. points: [[x, y], …]; closed: true joins the ends (then fill works); smooth: true curves through the points; arrow: none|end|start|both.',
    fields: { points: 'pts', closed: 'bool', smooth: 'bool', arrow: ARROW },
    required: ['points'],
    resolve(o, c) {
      const closed = o.closed === true;
      const raw = c.pts(o.points);
      const pts = o.smooth === true ? smooth(raw, closed) : raw;
      const shape = path(c, o, 'shape', pts, { closed, fill: c.color(o.fill, null), ...arrows(o.arrow, 'none') });
      return [shape, ...labelFor(o, c, [shape], 'above')];
    },
  },
  rect: {
    doc: 'A box. at: its centre [x, y]; size: [width, height]. Label default center.',
    fields: { at: 'ptref', size: 'pt' },
    required: ['at', 'size'],
    resolve(o, c) {
      const [x, y] = c.pt(o.at);
      const [w, h] = c.pt(o.size, [1, 1]);
      const pts: P[] = [[x - w / 2, y + h / 2], [x + w / 2, y + h / 2], [x + w / 2, y - h / 2], [x - w / 2, y - h / 2]];
      const shape = path(c, o, 'shape', pts, { closed: true, fill: c.color(o.fill, null) });
      return [shape, ...labelFor(o, c, [shape], 'center')];
    },
  },
  circle: {
    doc: 'A circle. at: centre; r: radius (scene units). Label default center.',
    fields: { at: 'ptref', r: 'num' },
    required: ['at', 'r'],
    resolve(o, c) {
      const pts = circlePts(c, c.pt(o.at), c.num(o.r, 1));
      pts.pop();
      const shape = path(c, o, 'shape', pts, { closed: true, fill: c.color(o.fill, null) });
      return [shape, ...labelFor(o, c, [shape], 'center')];
    },
  },
  arc: {
    doc: 'Part of a circle, e.g. to mark an angle. at: centre; r: radius; from, to: angles in degrees, counterclockwise from +x; arrow: none|end|start|both. Label sits outside the middle of the arc.',
    fields: { at: 'ptref', r: 'num', from: 'num', to: 'num', arrow: ARROW },
    required: ['at', 'r', 'to'],
    resolve(o, c) {
      const at = c.pt(o.at);
      const r = c.num(o.r, 1);
      const a0 = c.num(o.from, 0);
      const a1 = c.num(o.to, 90);
      const shape = path(c, o, 'shape', circlePts(c, at, r, a0, a1), { fill: c.color(o.fill, null), ...arrows(o.arrow, 'none') });
      const words = c.text(o.label);
      if (!words) return [shape];
      const mid = (((a0 + a1) / 2) * Math.PI) / 180;
      const tip: P = [at[0] + r * Math.cos(mid), at[1] + r * Math.sin(mid)];
      const [ux, uy] = pxDir(c, at, tip);
      return [shape, text(c, 'label', tip, words, { dx: ux * 12, dy: uy * 12, anchor: Math.abs(ux) < 0.35 ? 'middle' : ux > 0 ? 'start' : 'end', baseline: Math.abs(uy) < 0.35 ? 'middle' : uy > 0 ? 'top' : 'bottom', size: c.num(o.labelSize, 14), color: c.color(o.labelColor, null) ?? colorCss('fg')! })];
    },
  },
  text: {
    doc: 'Words or an equation. at: [x, y] or an object id; text: may hold \\( TeX \\) and [[expr]]; size: px (default 15); anchor: start|middle|end (where `at` is: left end, middle or right end).',
    fields: { at: 'ptref', text: 'text', size: 'num', anchor: 'enum:start|middle|end' },
    required: ['at', 'text'],
    resolve(o, c) {
      const anchor = (o.anchor === 'start' || o.anchor === 'end' ? o.anchor : 'middle') as TextPrim['anchor'];
      return [text(c, 'text', c.pt(o.at), c.text(o.text), { size: c.num(o.size, 15), anchor, color: c.color(o.color, colorCss('fg'))!, opacity: c.num(o.opacity, 1) })];
    },
  },
  axes: {
    doc: 'Coordinate axes, drawn in the scene\'s own units (so plots and points line up with them). x, y: [min, max]; xStep, yStep: tick spacing (default automatic); xLabel, yLabel; grid: true for grid lines; numbers: false to hide tick numbers.',
    fields: { x: 'range', y: 'range', xStep: 'num', yStep: 'num', xLabel: 'text', yLabel: 'text', grid: 'bool', numbers: 'bool' },
    required: ['x', 'y'],
    resolve(o, c) {
      const [xa, xb] = c.pt(o.x, [0, 1]);
      const [ya, yb] = c.pt(o.y, [0, 1]);
      const ox = Math.min(Math.max(0, xa), xb);
      const oy = Math.min(Math.max(0, ya), yb);
      const muted = colorCss('muted')!;
      const out: Prim[] = [
        path(c, o, 'xaxis', [[xa, oy], [xb, oy]], { arrowEnd: true, width: c.num(o.width, 1.5) }),
        path(c, o, 'yaxis', [[ox, ya], [ox, yb]], { arrowEnd: true, width: c.num(o.width, 1.5) }),
      ];
      const tickPx = 4;
      const ticks = (axis: 'x' | 'y', from: number, to: number, stepV: unknown) => {
        let step = c.num(stepV, NaN);
        if (!(step > 0)) step = niceStep(to - from);
        const first = Math.ceil(from / step - 1e-9);
        for (let k = first, n = 0; k * step <= to + 1e-9 && n < 60; k++, n++) {
          const v = +(k * step).toPrecision(12);
          if (Math.abs(v - (axis === 'x' ? ox : oy)) < step * 1e-6) continue;
          if (Math.abs(v - to) < step * 0.25) continue; // leave room for the arrow
          const at: P = axis === 'x' ? [v, oy] : [ox, v];
          const p = c.toPx(at);
          const ends: P[] = axis === 'x' ? [c.fromPx([p[0], p[1] - tickPx]), c.fromPx([p[0], p[1] + tickPx])] : [c.fromPx([p[0] - tickPx, p[1]]), c.fromPx([p[0] + tickPx, p[1]])];
          out.push(path(c, o, `${axis}t:${v}`, ends, { width: 1.2 }));
          if (o.grid === true) {
            const g: P[] = axis === 'x' ? [[v, ya], [v, yb]] : [[xa, v], [xb, v]];
            out.push(path(c, o, `${axis}g:${v}`, g, { width: 1, stroke: muted, opacity: 0.35 }));
          }
          if (o.numbers !== false) {
            const label = String(+v.toPrecision(6));
            out.push(text(c, `${axis}n:${v}`, at, label, axis === 'x' ? { dy: 7, baseline: 'top', size: 11, color: muted } : { dx: -7, anchor: 'end', size: 11, color: muted }));
          }
        }
      };
      ticks('x', xa, xb, o.xStep);
      ticks('y', ya, yb, o.yStep);
      const xl = c.text(o.xLabel);
      const yl = c.text(o.yLabel);
      if (xl) out.push(text(c, 'xlabel', [xb, oy], xl, { dy: 9, anchor: 'end', baseline: 'top', size: 13 }));
      if (yl) out.push(text(c, 'ylabel', [ox, yb], yl, { dx: 9, anchor: 'start', baseline: 'top', size: 13 }));
      return out;
    },
  },
  plot: {
    doc: 'A graph. Either fn: an expression in x (e.g. "a*sin(x)") over domain: [from, to], or a parametric curve xt, yt: expressions in t over domain. samples (default 160). Label default just above the right end.',
    fields: { fn: 'fn:x', xt: 'fn:t', yt: 'fn:t', domain: 'range', samples: 'num' },
    required: ['domain'],
    resolve(o, c) {
      const [a, b] = c.pt(o.domain);
      const n = Math.max(8, Math.min(600, Math.round(c.num(o.samples, 160))));
      let f: (v: number) => P;
      if (o.fn !== undefined) {
        const fx = c.fn(o.fn, 'x');
        f = (x) => [x, fx(x)];
      } else {
        const fx = c.fn(o.xt, 't');
        const fy = c.fn(o.yt, 't');
        f = (t) => [fx(t), fy(t)];
      }
      const runs = sampleRuns(c, f, a, b, n);
      const prims: Prim[] = runs.map((pts, i) => path(c, o, i ? `shape${i}` : 'shape', pts, { stroke: c.color(o.color, colorCss('blue')), width: c.num(o.width, 2.5) }));
      const last = runs.at(-1)?.at(-1);
      if (!last) return prims;
      const label = labelFor(o, c, prims, 'right', last);
      if (o.labelPos === undefined) for (const t of label) Object.assign(t, { dx: -4, dy: -8, anchor: 'end', baseline: 'bottom' });
      return [...prims, ...label];
    },
  },
  area: {
    doc: 'The region between two graphs (or a graph and y = 0). fn: expression in x; fn2: the lower edge (default "0"); domain: [from, to]. Takes fill (default blue).',
    fields: { fn: 'fn:x', fn2: 'fn:x', domain: 'range' },
    required: ['fn', 'domain'],
    resolve(o, c) {
      const [a, b] = c.pt(o.domain);
      const top = c.fn(o.fn, 'x');
      const bottom = c.fn(o.fn2 ?? '0', 'x');
      const n = 120;
      const up: P[] = [];
      const down: P[] = [];
      for (let i = 0; i <= n; i++) {
        const x = a + ((b - a) * i) / n;
        up.push([x, top(x)]);
        down.push([x, bottom(x)]);
      }
      const pts = [...up, ...down.reverse()].filter((p) => Number.isFinite(p[1]));
      const fill = c.color(o.fill, colorCss('blue'));
      const shape = path(c, o, 'shape', pts, { closed: true, fill, stroke: o.color === undefined ? null : c.color(o.color, null), width: c.num(o.width, 1) });
      return [shape, ...labelFor(o, c, [shape], 'center')];
    },
  },
  brace: {
    doc: 'A curly brace along a span, with an optional label at its tip. from, to: points or object ids; it sits on the left of the direction from → to (left to right: above; swap them for below); depth: px (default 10).',
    fields: { from: 'ptref', to: 'ptref', depth: 'num' },
    required: ['from', 'to'],
    resolve(o, c) {
      const a = c.toPx(c.pt(o.from));
      const b = c.toPx(c.pt(o.to));
      const L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      const u: P = [(b[0] - a[0]) / L, (b[1] - a[1]) / L];
      const nrm: P = [u[1], -u[0]];
      const q = c.num(o.depth, 10);
      const sm = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));
      const k = Math.min(0.12, 14 / L);
      const off = (s: number) => {
        const h = s <= 0.5 ? s : 1 - s;
        return q * 0.5 * sm(h / k) + q * 0.5 * sm((h - (0.5 - k)) / k);
      };
      const gap = 3;
      const pts: P[] = [];
      for (let i = 0; i <= 80; i++) {
        const s = i / 80;
        const d = gap + off(s);
        pts.push(c.fromPx([a[0] + u[0] * L * s + nrm[0] * d, a[1] + u[1] * L * s + nrm[1] * d]));
      }
      const shape = path(c, o, 'shape', pts, { width: c.num(o.width, 1.5) });
      const words = c.text(o.label);
      if (!words) return [shape];
      const tip = pts[40]!;
      return [
        shape,
        text(c, 'label', tip, words, {
          dx: nrm[0] * 6,
          dy: nrm[1] * 6,
          anchor: Math.abs(nrm[0]) < 0.5 ? 'middle' : nrm[0] > 0 ? 'start' : 'end',
          baseline: Math.abs(nrm[1]) < 0.5 ? 'middle' : nrm[1] > 0 ? 'top' : 'bottom',
          size: c.num(o.labelSize, 14),
          color: c.color(o.labelColor, null) ?? colorCss('fg')!,
        }),
      ];
    },
  },
  cells: {
    doc: 'A row or grid of boxes with values: an array, a table, a register, memory, a matrix. at: centre of the whole grid; values: ["a", "b", …] for one row or [[…], […]] for rows (top row first); size: [width, height] of one cell (default [1, 1]); textSize: px; widths: relative column widths (e.g. bit fields); colors: fill colours in the same shape as values; rowLabels, colLabels: lists of text. Highlight single cells with {"id": …, "cells": [[row, col], …]}.',
    fields: { at: 'ptref', values: 'grid', size: 'pt', textSize: 'num', widths: 'nums', colors: 'colors', rowLabels: 'texts', colLabels: 'texts' },
    required: ['at', 'values'],
    resolve(o, c) {
      const rows = gridRows(o.values);
      const fills = gridRows(o.colors);
      const nr = rows.length;
      const nc = Math.max(1, ...rows.map((r) => r.length));
      const [cx, cy] = c.pt(o.at);
      const [cw, ch] = c.pt(o.size, [1, 1]);
      const rel = Array.from({ length: nc }, (_, i) => Math.max(0, c.num((o.widths as unknown[] | undefined)?.[i], 1)));
      const sum = rel.reduce((a, b) => a + b, 0) || 1;
      const W = cw * nc;
      const left = cx - W / 2;
      const top = cy + (ch * nr) / 2;
      const xs: number[] = [left];
      for (const r of rel) xs.push(xs.at(-1)! + (W * r) / sum);
      const out: Prim[] = [];
      const fallbackFill = c.color(o.fill, null);
      for (let r = 0; r < nr; r++) {
        const y0 = top - r * ch;
        for (let k = 0; k < nc; k++) {
          const x0 = xs[k]!;
          const x1 = xs[k + 1]!;
          const fill = fills[r]?.[k] !== undefined ? c.color(fills[r]![k], null) : fallbackFill;
          out.push(path(c, o, `cell:${r},${k}`, [[x0, y0], [x1, y0], [x1, y0 - ch], [x0, y0 - ch]], { closed: true, fill, width: c.num(o.width, 1.5), fillOpacity: c.num(o.fillOpacity, fill ? 0.3 : 0.25) }));
          const v = rows[r]![k];
          if (v !== undefined && v !== null && v !== '') out.push(text(c, `val:${r},${k}`, [(x0 + x1) / 2, y0 - ch / 2], c.text(v), { size: c.num(o.textSize, 14), color: c.color(o.color, colorCss('fg'))! }));
        }
        const rl = (o.rowLabels as unknown[] | undefined)?.[r];
        if (rl !== undefined) out.push(text(c, `rowlabel:${r}`, [left, y0 - ch / 2], c.text(rl), { dx: -8, anchor: 'end', size: 12, color: colorCss('muted')! }));
      }
      for (let k = 0; k < nc; k++) {
        const cl = (o.colLabels as unknown[] | undefined)?.[k];
        if (cl !== undefined) out.push(text(c, `collabel:${k}`, [(xs[k]! + xs[k + 1]!) / 2, top], c.text(cl), { dy: -5, baseline: 'bottom', size: 12, color: colorCss('muted')! }));
      }
      const label = labelFor(o, c, out.filter((p) => p.kind === 'path'), 'above');
      if (o.colLabels && label[0] && label[0].baseline === 'bottom') label[0].dy -= 18;
      return [...out, ...label];
    },
  },
  flow: {
    doc: 'Dots moving steadily along a path, for something flowing or travelling (fluid, current, signals, data). along: an object id (line, arrow, polyline, plot, circle) or a list of points; count (default 8); speed: scene units per second (default: once round in 4 s); size: dot radius in px (default 3).',
    fields: { along: 'along', count: 'num', speed: 'num', size: 'num' },
    required: ['along'],
    resolve(o, c) {
      let pts: P[] = [];
      let closed = false;
      if (typeof o.along === 'string') {
        const target = c.ref(o.along)?.find((p) => p.kind === 'path' || p.kind === 'flow');
        if (target && (target.kind === 'path' || target.kind === 'flow')) {
          pts = target.pts;
          closed = target.kind === 'path' && target.closed;
        }
      } else pts = c.pts(o.along);
      if (closed && pts.length) pts = [...pts, pts[0]!];
      if (pts.length < 2) return [];
      const L = length(pts);
      return [
        {
          ...base,
          kind: 'flow',
          key: 'shape',
          pts,
          count: Math.max(1, Math.min(80, Math.round(c.num(o.count, 8)))),
          speed: c.num(o.speed, L / 4),
          r: c.num(o.size, 3),
          color: c.color(o.color, colorCss('blue'))!,
          opacity: c.num(o.opacity, 1),
        },
      ];
    },
  },
};

/** The centre of the first closed outline or dot of `prims`, and how to stop a line at its edge. */
export function edgePoint(c: Ctx, prims: Prim[], toward: P): P {
  const mid = center(prims.filter((p) => p.key !== 'label')) ?? center(prims) ?? toward;
  const shape = prims.find((p) => p.key === 'shape' || p.key.startsWith('cell:')) ?? prims[0];
  if (!shape) return mid;
  const M = c.toPx(mid);
  const T = c.toPx(toward);
  const len = Math.hypot(T[0] - M[0], T[1] - M[1]);
  if (len < 1e-9) return mid;
  const u: P = [(T[0] - M[0]) / len, (T[1] - M[1]) / len];
  const gap = 2;
  if (shape.kind === 'dot') return c.fromPx([M[0] + u[0] * (shape.r + gap), M[1] + u[1] * (shape.r + gap)]);
  if (shape.kind === 'text') {
    const back = Math.min(len * 0.45, shape.size * 0.9);
    return c.fromPx([M[0] + u[0] * back, M[1] + u[1] * back]);
  }
  if (shape.kind === 'path' && shape.closed) {
    // Where the ray from the middle toward `toward` leaves the outline.
    const ring = shape.pts.map((p) => c.toPx(p));
    let best = Infinity;
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i]!;
      const b = ring[(i + 1) % ring.length]!;
      const ex = b[0] - a[0];
      const ey = b[1] - a[1];
      const den = u[0] * ey - u[1] * ex;
      if (Math.abs(den) < 1e-12) continue;
      const s = ((a[0] - M[0]) * ey - (a[1] - M[1]) * ex) / den;
      const r = ((a[0] - M[0]) * u[1] - (a[1] - M[1]) * u[0]) / den;
      if (s > 0 && r >= -1e-9 && r <= 1 + 1e-9) best = Math.min(best, s);
    }
    if (best < Infinity && best < len) return c.fromPx([M[0] + u[0] * (best + gap), M[1] + u[1] * (best + gap)]);
  }
  return mid;
}
