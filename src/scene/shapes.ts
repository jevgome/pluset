// What every scene object is drawn as: a few primitives (paths, dots, text, moving dots), in the
// scene's own coordinates. Animation works on these alone (lerp, morph, draw-on, fade), so a new
// kind of object needs only to say which primitives it is made of.

export type P = [number, number];

interface Base {
  /** Which part of its object this is ("shape", "label", "cell:0,2" …): parts of the same name morph into each other. */
  key: string;
  opacity: number;
  /** How strongly it is highlighted (0–1), and in which colour. */
  hl: number;
  hlColor: string;
}

export interface PathPrim extends Base {
  kind: 'path';
  pts: P[];
  closed: boolean;
  stroke: string | null;
  fill: string | null;
  fillOpacity: number;
  /** Line width in pixels. */
  width: number;
  dash: boolean;
  arrowStart: boolean;
  arrowEnd: boolean;
  /** How much of the line is drawn (0–1), for drawing it on. */
  reveal: number;
}

export interface DotPrim extends Base {
  kind: 'dot';
  at: P;
  /** Radius in pixels. */
  r: number;
  fill: string;
}

export interface TextPrim extends Base {
  kind: 'text';
  at: P;
  /** Offset from `at`, in pixels (x right, y down), so labels keep their distance at any zoom. */
  dx: number;
  dy: number;
  text: string;
  size: number;
  color: string;
  anchor: 'start' | 'middle' | 'end';
  /** Where `at` is vertically: the text's top, middle or bottom. */
  baseline: 'top' | 'middle' | 'bottom';
}

/** Dots moving along a line without end (a current, a flow, data on a wire). */
export interface FlowPrim extends Base {
  kind: 'flow';
  pts: P[];
  count: number;
  /** Scene units per second. */
  speed: number;
  r: number;
  color: string;
}

export type Prim = PathPrim | DotPrim | TextPrim | FlowPrim;

export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const lerpP = (a: P, b: P, t: number): P => [lerp(a[0], b[0], t), lerp(a[1], b[1], t)];

/** A colour partway between two (CSS colours). */
export function lerpColor(a: string | null, b: string | null, t: number): string | null {
  if (a === b || t >= 1) return b;
  if (t <= 0) return a;
  if (!a) return b;
  if (!b) return a;
  return `color-mix(in srgb, ${a} ${Math.round((1 - t) * 100)}%, ${b})`;
}

export function length(pts: P[], closed = false): number {
  let L = 0;
  for (let i = 1; i < pts.length; i++) L += Math.hypot(pts[i]![0] - pts[i - 1]![0], pts[i]![1] - pts[i - 1]![1]);
  if (closed && pts.length > 2) L += Math.hypot(pts[0]![0] - pts.at(-1)![0], pts[0]![1] - pts.at(-1)![1]);
  return L;
}

/** The point a fraction `f` of the way along a line. */
export function pointAt(pts: P[], f: number, closed = false): P {
  const ring = closed && pts.length > 2 ? [...pts, pts[0]!] : pts;
  if (ring.length < 2) return ring[0] ?? [0, 0];
  const L = length(ring);
  let want = Math.max(0, Math.min(1, f)) * L;
  for (let i = 1; i < ring.length; i++) {
    const a = ring[i - 1]!;
    const b = ring[i]!;
    const d = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (want <= d || i === ring.length - 1) return d ? lerpP(a, b, Math.min(1, want / d)) : b;
    want -= d;
  }
  return ring.at(-1)!;
}

/** The first fraction `f` of a line. */
export function truncate(pts: P[], f: number): P[] {
  if (f >= 1 || pts.length < 2) return pts;
  const L = length(pts) * Math.max(0, f);
  const out: P[] = [pts[0]!];
  let run = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]!;
    const b = pts[i]!;
    const d = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (run + d >= L) {
      out.push(d ? lerpP(a, b, (L - run) / d) : b);
      return out;
    }
    out.push(b);
    run += d;
  }
  return out;
}

/** `n` points evenly spaced along a line (closed: around it), so two lines can morph point by point. */
export function resample(pts: P[], n: number, closed: boolean): P[] {
  if (pts.length === 0) return [];
  if (pts.length === 1) return Array.from({ length: n }, () => pts[0]!);
  const out: P[] = [];
  for (let i = 0; i < n; i++) out.push(pointAt(pts, closed ? i / n : i / (n - 1), closed));
  return out;
}

export function bbox(prims: Prim[]): { x0: number; y0: number; x1: number; y1: number } | null {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  const add = ([x, y]: P) => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    x0 = Math.min(x0, x);
    y0 = Math.min(y0, y);
    x1 = Math.max(x1, x);
    y1 = Math.max(y1, y);
  };
  for (const p of prims) {
    if (p.kind === 'path' || p.kind === 'flow') p.pts.forEach(add);
    else add(p.at);
  }
  return x0 === Infinity ? null : { x0, y0, x1, y1 };
}

export function center(prims: Prim[]): P | null {
  const b = bbox(prims);
  return b ? [(b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2] : null;
}

export function translate(prims: Prim[], d: P): Prim[] {
  if (!d[0] && !d[1]) return prims;
  const mv = (p: P): P => [p[0] + d[0], p[1] + d[1]];
  return prims.map((p) => (p.kind === 'path' || p.kind === 'flow' ? { ...p, pts: p.pts.map(mv) } : { ...p, at: mv(p.at) }));
}

/** Prims as they are a fraction `t` of the way through appearing: lines draw on, the rest fades in. */
export function appear(prims: Prim[], t: number): Prim[] {
  return prims.map((p) => (p.kind === 'path' ? { ...p, reveal: p.reveal * t, fillOpacity: p.fillOpacity * t, opacity: p.opacity * Math.min(1, t * 4) } : { ...p, opacity: p.opacity * t }));
}

export const fade = (prims: Prim[], t: number): Prim[] => prims.map((p) => ({ ...p, opacity: p.opacity * t }));

function lerpPair(a: Prim, b: Prim, t: number): Prim[] {
  const hl = lerp(a.hl, b.hl, t);
  const hlColor = t < 0.5 ? a.hlColor : b.hlColor;
  const opacity = lerp(a.opacity, b.opacity, t);
  if (a.kind === 'path' && b.kind === 'path') {
    let pa = a.pts;
    let pb = b.pts;
    if (pa.length !== pb.length || a.closed !== b.closed) {
      const n = Math.min(240, Math.max(pa.length, pb.length, a.closed || b.closed ? 48 : 2));
      pa = resample(pa, n, a.closed);
      pb = resample(pb, n, b.closed);
    }
    return [
      {
        ...b,
        pts: pa.map((p, i) => lerpP(p, pb[i]!, t)),
        closed: t < 0.5 ? a.closed && b.closed : b.closed,
        stroke: lerpColor(a.stroke, b.stroke, t),
        fill: lerpColor(a.fill, b.fill, t),
        fillOpacity: lerp(a.fill ? a.fillOpacity : 0, b.fill ? b.fillOpacity : 0, t),
        width: lerp(a.width, b.width, t),
        reveal: lerp(a.reveal, b.reveal, t),
        arrowStart: t < 0.5 ? a.arrowStart : b.arrowStart,
        arrowEnd: t < 0.5 ? a.arrowEnd : b.arrowEnd,
        hl,
        hlColor,
        opacity,
      },
    ];
  }
  if (a.kind === 'dot' && b.kind === 'dot') {
    return [{ ...b, at: lerpP(a.at, b.at, t), r: lerp(a.r, b.r, t), fill: lerpColor(a.fill, b.fill, t)!, hl, hlColor, opacity }];
  }
  if (a.kind === 'text' && b.kind === 'text') {
    const moved = { at: lerpP(a.at, b.at, t), dx: lerp(a.dx, b.dx, t), dy: lerp(a.dy, b.dy, t), size: lerp(a.size, b.size, t), hl, hlColor };
    if (a.text === b.text && a.anchor === b.anchor) return [{ ...b, ...moved, color: lerpColor(a.color, b.color, t)!, opacity }];
    // Different words: the old fades out as the new fades in, both moving.
    return [
      { ...a, ...moved, key: `${a.key}~old`, opacity: a.opacity * (1 - t) },
      { ...b, ...moved, opacity: b.opacity * t },
    ];
  }
  if (a.kind === 'flow' && b.kind === 'flow') {
    const n = Math.min(240, Math.max(a.pts.length, b.pts.length));
    const pa = resample(a.pts, n, false);
    const pb = resample(b.pts, n, false);
    return [{ ...b, pts: pa.map((p, i) => lerpP(p, pb[i]!, t)), speed: lerp(a.speed, b.speed, t), r: lerp(a.r, b.r, t), color: lerpColor(a.color, b.color, t)!, hl, hlColor, opacity }];
  }
  return [...fade([a], 1 - t), ...fade([b], t)];
}

/**
 * Prims a fraction `t` of the way from `a` to `b`: parts with the same key change smoothly, the
 * rest fade. `morph` (one object becoming another): if no parts match, the old moves to where
 * the new is as it fades, and the new comes from there.
 */
export function lerpPrims(a: Prim[], b: Prim[], t: number, morph = false): Prim[] {
  if (t <= 0) return a;
  if (t >= 1) return b;
  const byKey = new Map(a.map((p) => [p.key, p]));
  const matched = b.some((p) => byKey.has(p.key));
  if (morph && !matched) {
    const ca = center(a);
    const cb = center(b);
    if (ca && cb) {
      const d: P = [cb[0] - ca[0], cb[1] - ca[1]];
      return [...fade(translate(a, [d[0] * t, d[1] * t]), 1 - t), ...fade(translate(b, [-d[0] * (1 - t), -d[1] * (1 - t)]), t)];
    }
  }
  const out: Prim[] = [];
  const used = new Set<string>();
  for (const p of b) {
    const q = byKey.get(p.key);
    if (q) {
      used.add(p.key);
      out.push(...lerpPair(q, p, t));
    } else out.push(...appear([p], t));
  }
  for (const q of a) if (!used.has(q.key)) out.push(...fade([q], 1 - t));
  return out;
}
