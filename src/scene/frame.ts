// One picture of a scene: at a step, or partway from one step to the next. Pure (no DOM), so
// what the student sees at any moment follows from the scene, the step and the time alone.

import { evaluate, compile, fillText, type Env } from './expr';
import { envFor, type Scene, type State, type View } from './model';
import { colorCss, edgePoint, OBJECT_TYPES, type Ctx } from './objects';
import { CELL_REF } from './model';
import { appear, bbox, center, fade, lerp, lerpPrims, pointAt, translate, type P, type Prim } from './shapes';

/** Width of the drawing in pixels (the SVG scales to fit wherever it's shown). */
export const WIDTH = 640;

export interface Layout {
  view: { x0: number; y0: number; x1: number; y1: number };
  width: number;
  height: number;
  toPx(p: P): P;
  fromPx(p: P): P;
}

export function layoutFor(v: View): Layout {
  const [x0, x1] = v.x;
  const [y0, y1] = v.y;
  const height = Math.round(WIDTH * (v.aspect ?? (y1 - y0) / (x1 - x0)));
  const sx = WIDTH / (x1 - x0);
  const sy = height / (y1 - y0);
  return {
    view: { x0, y0, x1, y1 },
    width: WIDTH,
    height,
    toPx: ([x, y]) => [(x - x0) * sx, (y1 - y) * sy],
    fromPx: ([px, py]) => [x0 + px / sx, y1 - py / sy],
  };
}

/** Keeps a view's shape between a wide strip and a tall page (one scene unit stays as tall as it is wide). */
function sane(v: View): View {
  if (v.aspect) return v;
  const w = v.x[1] - v.x[0];
  const h = v.y[1] - v.y[0];
  const r = h / w;
  if (r > 1.1) {
    const nw = h / 1.1;
    const cx = (v.x[0] + v.x[1]) / 2;
    return { x: [cx - nw / 2, cx + nw / 2], y: v.y };
  }
  if (r < 0.3) {
    const nh = w * 0.3;
    const cy = (v.y[0] + v.y[1]) / 2;
    return { x: v.x, y: [cy - nh / 2, cy + nh / 2] };
  }
  return v;
}

/** The scene's view, or one fitted around everything it draws at any step. */
export function viewFor(scene: Scene, states: State[]): View {
  if (scene.view) return sane(scene.view);
  let guess: View = { x: [0, 10], y: [0, 6] };
  // Twice: sizes in pixels (dots, ticks) depend on the view.
  for (let pass = 0; pass < 2; pass++) {
    const layout = layoutFor(guess);
    let box: { x0: number; y0: number; x1: number; y1: number } | null = null;
    states.forEach((_, k) => {
      const b = bbox(frame(scene, states, k, k, 1, {}, layout));
      if (b) box = box ? { x0: Math.min(box.x0, b.x0), y0: Math.min(box.y0, b.y0), x1: Math.max(box.x1, b.x1), y1: Math.max(box.y1, b.y1) } : b;
    });
    if (!box) return guess;
    const { x0, y0, x1, y1 } = box;
    const w = Math.max(x1 - x0, 1e-6);
    const h = Math.max(y1 - y0, 1e-6);
    const m = 0.12 * Math.max(w, h);
    guess = sane({ x: [x0 - m, x1 + m], y: [y0 - m, y1 + m] });
  }
  return guess;
}

function makeCtx(env: Env, layout: Layout, ref: (id: string) => Prim[] | null): Ctx {
  const num = (v: unknown, fallback = 0) => {
    if (v === undefined || v === null) return fallback;
    const n = evaluate(v, env);
    return Number.isFinite(n) ? n : fallback;
  };
  // "id", or "id[r,c]" / "id[c]" for one cell of a grid.
  const target = (v: string): Prim[] | null => {
    const m = CELL_REF.exec(v);
    if (!m) return ref(v);
    const cell = m[3] === undefined ? `0,${m[2]}` : `${m[2]},${m[3]}`;
    const prims = ref(m[1]!)?.filter((p) => p.key === `cell:${cell}` || p.key === `val:${cell}`);
    return prims?.length ? prims : null;
  };
  const pt = (v: unknown, fallback: P = [0, 0]): P => {
    if (typeof v === 'string') {
      const prims = target(v);
      return (prims && (center(prims.filter((p) => p.key !== 'label')) ?? center(prims))) ?? fallback;
    }
    return Array.isArray(v) && v.length === 2 ? [num(v[0], fallback[0]), num(v[1], fallback[1])] : fallback;
  };
  const ctx: Ctx = {
    env,
    num,
    pt,
    end(v, toward) {
      if (typeof v !== 'string') return pt(v);
      const prims = target(v);
      return prims ? edgePoint(ctx, prims, toward) : toward;
    },
    pts: (v) => (Array.isArray(v) ? v.map((p) => pt(p)) : []),
    text: (v) => (v === undefined || v === null ? '' : fillText(String(v), env)),
    color: (v, fallback) => (typeof v === 'string' ? colorCss(v) : fallback),
    fn(src, variable) {
      if (typeof src === 'number') return () => src;
      try {
        const { run } = compile(String(src));
        const local: Env = { ...env };
        return (x) => {
          local[variable] = x;
          return run(local);
        };
      } catch {
        return () => NaN;
      }
    },
    ref,
    toPx: layout.toPx,
    fromPx: layout.fromPx,
    view: layout.view,
  };
  return ctx;
}

/** Resolves objects of one state to primitives, each once, following references between them. */
function resolver(scene: Scene, state: State, env: Env, layout: Layout): (id: string) => Prim[] {
  const done = new Map<string, Prim[]>();
  const busy = new Set<string>();
  const get = (id: string): Prim[] => {
    const hit = done.get(id);
    if (hit) return hit;
    const st = state.objects.get(id);
    if (!st || busy.has(id)) return [];
    busy.add(id);
    let prims: Prim[];
    try {
      prims = OBJECT_TYPES[st.props.type]!.resolve(st.props, makeCtx(env, layout, (r) => (state.objects.has(r) ? get(r) : null)));
    } catch {
      prims = [];
    }
    busy.delete(id);
    prims = prims.filter(finite);
    done.set(id, prims);
    return prims;
  };
  return get;
}

const okP = (p: P) => Number.isFinite(p[0]) && Number.isFinite(p[1]);
const finite = (p: Prim) => (p.kind === 'path' || p.kind === 'flow' ? p.pts.length > 0 && p.pts.every(okP) : okP(p.at));

/** The path a moving object follows: the first line of the object it moves along. */
function trackOf(prims: Prim[]): P[] | null {
  const p = prims.find((q) => q.kind === 'path' || q.kind === 'flow');
  if (!p || (p.kind !== 'path' && p.kind !== 'flow')) return null;
  return p.kind === 'path' && p.closed ? [...p.pts, p.pts[0]!] : p.pts;
}

/** `prims` moved so their middle is a fraction `f` along the path of `alongId`. */
function placeAlong(prims: Prim[], track: P[] | null, f: number): Prim[] {
  const c = center(prims.filter((p) => p.key !== 'label')) ?? center(prims);
  if (!track || !c) return prims;
  const to = pointAt(track, f);
  return translate(prims, [to[0] - c[0], to[1] - c[1]]);
}

function highlight(prims: Prim[], h: { color: string; cells: Set<string> | null } | undefined, strength: number): Prim[] {
  if (!h || strength <= 0) return prims;
  const color = colorCss(h.color)!;
  return prims.map((p) => {
    if (h.cells) {
      const cell = /^(?:cell|val):(.+)$/.exec(p.key)?.[1];
      if (!cell || !h.cells.has(cell)) return p;
    }
    return { ...p, hl: Math.max(p.hl, strength), hlColor: color };
  });
}

/** Values the params have: the step's own, unless the student moved a slider. */
export function paramsAt(state: State, overrides: Record<string, number>): Record<string, number> {
  return { ...state.params, ...overrides };
}

/**
 * What to draw a fraction `t` (0–1, already eased) of the way from step `a` to step `b` (a === b:
 * at step `a`). Each primitive's key is "objectId/part", stable from frame to frame.
 */
export function frame(scene: Scene, states: State[], a: number, b: number, t: number, overrides: Record<string, number>, layout: Layout): Prim[] {
  const SA = states[a]!;
  const SB = states[b]!;
  const still = a === b || t >= 1;
  const S = still ? SB : SA;
  const pa = paramsAt(S, overrides);
  const pb = paramsAt(SB, overrides);
  const params = still ? pb : Object.fromEntries(Object.keys(pb).map((k) => [k, lerp(pa[k] ?? pb[k]!, pb[k]!, t)]));
  const env = envFor(scene, params);
  const resA = resolver(scene, S, env, layout);
  const resB = still ? resA : resolver(scene, SB, env, layout);
  const sources = new Set(SB.transforms.values());
  const out: Prim[] = [];

  const placed = (state: State, res: (id: string) => Prim[], id: string, prims: Prim[], f: number) => {
    const along = state.placed.get(id);
    return along ? placeAlong(prims, trackOf(res(along)), f) : prims;
  };

  for (const o of scene.objects) {
    const id = o.id;
    const inA = S.objects.get(id)!;
    const inB = SB.objects.get(id)!;
    let prims: Prim[];
    if (still) {
      prims = inB.visible ? placed(SB, resB, id, resB(id), 1) : [];
      prims = highlight(prims, SB.highlights.get(id), 1);
    } else {
      const f = SB.moves.has(id) ? t : 1;
      const A = inA.visible ? highlight(placed(SA, resA, id, resA(id), 1), SA.highlights.get(id), 1) : [];
      const B = inB.visible ? highlight(placed(SB, resB, id, resB(id), f), SB.highlights.get(id), 1) : [];
      if (inA.visible && inB.visible) prims = SB.moves.has(id) && !SA.placed.has(id) ? B : lerpPrims(A, B, t);
      else if (inB.visible) {
        const from = SB.transforms.get(id);
        prims = SB.moves.has(id) ? fade(B, Math.min(1, t * 3)) : from && SA.objects.get(from)?.visible ? lerpPrims(highlight(placed(SA, resA, from, resA(from), 1), SA.highlights.get(from), 1), B, t, true) : appear(B, t);
      } else if (inA.visible) prims = sources.has(id) ? [] : fade(A, 1 - t);
      else prims = [];
    }
    for (const p of prims) out.push({ ...p, key: `${id}/${p.key}` });
  }
  return out;
}

/** Ease in and out, so changes start and stop gently. */
export const ease = (t: number) => (t <= 0 ? 0 : t >= 1 ? 1 : t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);

export { envFor };
