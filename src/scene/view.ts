// A scene on the page: drawn as SVG, with a player for its steps (back, play/pause, next, jump to
// any step, replay a step, speed) and sliders for the values it lets the student change.

import { mathText } from '../ask/dom';
import { fillText, formatNumber } from './expr';
import { ease, envFor, frame, layoutFor, paramsAt, viewFor, type Layout } from './frame';
import { computeStates, parseScene, type Scene, type State } from './model';
import { length, lerpColor, pointAt, truncate, type P, type Prim } from './shapes';
import { div, PLAYER_CSS, StepPlayer, type Timeline } from './stepPlayer';

const SVG = 'http://www.w3.org/2000/svg';

export const SCENE_CSS = `${PLAYER_CSS}
.scene-stage > svg { display: block; width: 100%; height: auto; max-height: 100%; overflow: visible; }
.scene--big .scene-stage > svg { height: 100%; }
.sc-t { width: 100%; height: 100%; display: flex; pointer-events: none; }
.sc-t span { white-space: pre; line-height: 1.2; padding: 0 2px; text-shadow: 0 0 3px var(--sc-bg), 0 0 3px var(--sc-bg), 0 0 2px var(--sc-bg); }
.sc-t .math { font-size: 1.05em; }
.sc-t .math--display { display: inline-block; margin: 0; }
.scene-sliders { display: grid; grid-template-columns: auto 1fr auto; gap: 2px 8px; align-items: center; padding: 6px 10px; border-top: 1px solid var(--sc-line); }
.scene-sliders input { width: 100%; accent-color: var(--sc-accent); }
.scene-sliders output { font-variant-numeric: tabular-nums; min-width: 4.5em; text-align: right; }
.scene-problems { padding: 4px 10px 6px; color: var(--sc-muted); font-size: 11px; }
.scene-problems summary { cursor: pointer; }
.scene-problems ul { margin: 4px 0 0; padding-left: 1.2em; }
.scene-error { margin: 8px 0; padding: 8px 10px; border: 1px dashed #adb5bd; border-radius: 8px; color: #868e96; font-size: 12px; }
.scene-pending { margin: 8px 0; padding: 18px 10px; border: 1px dashed #adb5bd; border-radius: 8px; color: #868e96; font-size: 12px; text-align: center; }
`;

/* ---------- Drawing ---------- */

const FO_W = 600;

/** About how wide `text` is drawn, in pixels (TeX commands counted as one letter). */
function textWidth(text: string, size: number): number {
  const plain = text
    .replace(/\\[()[\]]/g, '')
    .replace(/\\[a-zA-Z]+/g, 'x')
    .replace(/[{}^_$]/g, '');
  const lines = plain.split('\n');
  return Math.max(...lines.map((l) => l.length)) * size * 0.56 + 4;
}
const FO_H = 200;
const fmt = (n: number) => (Math.round(n * 100) / 100).toString();
const pathD = (pts: P[], closed: boolean) => (pts.length ? `M${pts.map((p) => `${fmt(p[0])} ${fmt(p[1])}`).join('L')}${closed ? 'Z' : ''}` : '');

/** An arrowhead at the end of `pts` (pixels), and the line shortened so it doesn't show through the tip. */
function arrowHead(pts: P[], width: number): { head: string; pts: P[] } | null {
  if (pts.length < 2) return null;
  const tip = pts.at(-1)!;
  let i = pts.length - 2;
  while (i > 0 && Math.hypot(tip[0] - pts[i]![0], tip[1] - pts[i]![1]) < 2) i--;
  const from = pts[i]!;
  const d = Math.hypot(tip[0] - from[0], tip[1] - from[1]);
  const L = 8 + width * 1.6;
  if (length(pts) < L * 0.8 || d < 1e-6) return null;
  const ux = (tip[0] - from[0]) / d;
  const uy = (tip[1] - from[1]) / d;
  const bx = tip[0] - ux * L;
  const by = tip[1] - uy * L;
  const w = L * 0.42;
  const head = `M${fmt(tip[0])} ${fmt(tip[1])}L${fmt(bx - uy * w)} ${fmt(by + ux * w)}L${fmt(bx + uy * w)} ${fmt(by - ux * w)}Z`;
  const short = L * 0.7;
  const total = length(pts);
  return { head, pts: truncate(pts, Math.max(0, (total - short) / total)) };
}

class Painter {
  readonly svg: SVGSVGElement;
  private els = new Map<string, SVGElement>();
  private layout!: Layout;

  constructor() {
    this.svg = document.createElementNS(SVG, 'svg');
    this.svg.setAttribute('role', 'img');
  }

  setLayout(layout: Layout) {
    this.layout = layout;
    this.svg.setAttribute('viewBox', `0 0 ${layout.width} ${layout.height}`);
  }

  private get<K extends keyof SVGElementTagNameMap>(key: string, tag: K, used: Set<string>): SVGElementTagNameMap[K] {
    used.add(key);
    let el = this.els.get(key) as SVGElementTagNameMap[K] | undefined;
    if (!el || el.tagName !== tag) {
      el?.remove();
      el = document.createElementNS(SVG, tag);
      this.els.set(key, el);
    }
    this.svg.append(el); // keeps drawing order
    return el;
  }

  draw(prims: Prim[], clock: number) {
    const used = new Set<string>();
    const toPx = this.layout.toPx;
    for (const p of prims) {
      if (p.opacity <= 0.002) continue;
      const glow = p.hl > 0.01 ? `drop-shadow(0 0 ${fmt(3.5 * p.hl)}px ${p.hlColor})` : '';
      if (p.kind === 'path') {
        let pts = p.pts.map(toPx);
        let closed = p.closed;
        if (p.reveal < 1) {
          if (closed && pts.length) pts = [...pts, pts[0]!];
          pts = truncate(pts, p.reveal);
          closed = false;
        }
        if (pts.length < 2 && !(closed && pts.length > 2)) continue;
        const stroke = p.stroke ? lerpColor(p.stroke, p.hlColor, p.hl * 0.85) : null;
        const width = p.width + 1.5 * p.hl;
        const heads: string[] = [];
        if (stroke && p.arrowEnd && p.reveal > 0) {
          const h = arrowHead(pts, width);
          if (h) {
            heads.push(h.head);
            pts = h.pts;
          }
        }
        if (stroke && p.arrowStart && p.reveal > 0) {
          const h = arrowHead([...pts].reverse(), width);
          if (h) {
            heads.push(h.head);
            pts = h.pts.reverse();
          }
        }
        const el = this.get(p.key, 'path', used);
        el.setAttribute('d', pathD(pts, closed));
        const fill = p.fill ? lerpColor(p.fill, p.hlColor, p.hl * 0.6) : null;
        el.style.fill = fill ?? 'none';
        el.style.fillOpacity = String(Math.min(1, p.fillOpacity + 0.25 * p.hl));
        el.style.stroke = stroke ?? 'none';
        el.style.strokeWidth = fmt(width);
        el.style.strokeLinecap = 'round';
        el.style.strokeLinejoin = 'round';
        el.style.strokeDasharray = p.dash ? `${fmt(4 + 2 * p.width)} ${fmt(3 + 2 * p.width)}` : '';
        el.style.opacity = fmt(p.opacity);
        el.style.filter = glow;
        if (heads.length) {
          const h = this.get(`${p.key}#head`, 'path', used);
          h.setAttribute('d', heads.join(''));
          h.style.fill = stroke!;
          h.style.opacity = fmt(p.opacity);
          h.style.filter = glow;
        }
      } else if (p.kind === 'dot') {
        const el = this.get(p.key, 'circle', used);
        const [x, y] = toPx(p.at);
        el.setAttribute('cx', fmt(x));
        el.setAttribute('cy', fmt(y));
        el.setAttribute('r', fmt(p.r + 1.5 * p.hl));
        el.style.fill = lerpColor(p.fill, p.hlColor, p.hl * 0.85)!;
        el.style.opacity = fmt(p.opacity);
        el.style.filter = glow;
      } else if (p.kind === 'text') {
        const el = this.get(p.key, 'foreignObject', used);
        const [x, y] = toPx(p.at);
        const ax = x + p.dx;
        const ay = y + p.dy;
        // Kept inside the drawing (by an estimate of its size: measuring every frame would be slow).
        const w = textWidth(p.text, p.size);
        const h = p.size * (p.text.includes('\\[') || /\\(frac|int|sum)/.test(p.text) ? 2.2 : 1.3);
        const left = p.anchor === 'start' ? ax : p.anchor === 'end' ? ax - w : ax - w / 2;
        const top = p.baseline === 'top' ? ay : p.baseline === 'bottom' ? ay - h : ay - h / 2;
        const sx = Math.max(2 - left, Math.min(0, this.layout.width - 2 - (left + w)));
        const sy = Math.max(2 - top, Math.min(0, this.layout.height - 2 - (top + h)));
        el.setAttribute('x', fmt((p.anchor === 'start' ? ax : p.anchor === 'end' ? ax - FO_W : ax - FO_W / 2) + sx));
        el.setAttribute('y', fmt((p.baseline === 'top' ? ay : p.baseline === 'bottom' ? ay - FO_H : ay - FO_H / 2) + sy));
        el.setAttribute('width', String(FO_W));
        el.setAttribute('height', String(FO_H));
        el.style.opacity = fmt(p.opacity);
        el.style.overflow = 'visible';
        let box = el.firstElementChild as HTMLDivElement | null;
        if (!box) {
          box = document.createElement('div');
          box.className = 'sc-t';
          box.append(document.createElement('span'));
          el.append(box);
        }
        box.style.justifyContent = p.anchor === 'start' ? 'flex-start' : p.anchor === 'end' ? 'flex-end' : 'center';
        box.style.alignItems = p.baseline === 'top' ? 'flex-start' : p.baseline === 'bottom' ? 'flex-end' : 'center';
        const span = box.firstElementChild as HTMLSpanElement;
        if (span.dataset.text !== p.text) {
          span.dataset.text = p.text;
          span.replaceChildren(mathText(p.text));
        }
        span.style.fontSize = `${fmt(p.size)}px`;
        span.style.color = lerpColor(p.color, p.hlColor, p.hl * 0.9)!;
        span.style.fontWeight = p.hl > 0.5 ? '600' : '';
      } else if (p.kind === 'flow') {
        const el = this.get(p.key, 'g', used);
        const pts = p.pts.map(toPx);
        const L = length(p.pts);
        if (L <= 0) continue;
        while (el.childElementCount > p.count) el.lastElementChild!.remove();
        while (el.childElementCount < p.count) el.append(document.createElementNS(SVG, 'circle'));
        const off = (((clock * p.speed) % L) + L) % L;
        const closed = Math.hypot(p.pts[0]![0] - p.pts.at(-1)![0], p.pts[0]![1] - p.pts.at(-1)![1]) < L * 1e-6;
        [...el.children].forEach((c, i) => {
          const d = (off + (i * L) / p.count) % L;
          const [x, y] = pointAt(pts, d / L);
          // On an open path, dots fade in at the start and out at the end.
          const edge = closed ? 1 : Math.min(1, d / (0.08 * L), (L - d) / (0.08 * L));
          c.setAttribute('cx', fmt(x));
          c.setAttribute('cy', fmt(y));
          c.setAttribute('r', fmt(p.r));
          (c as SVGElement).style.fill = lerpColor(p.color, p.hlColor, p.hl * 0.85)!;
          (c as SVGElement).style.opacity = fmt(p.opacity * edge);
        });
      }
    }
    for (const [key, el] of this.els) {
      if (!used.has(key)) {
        el.remove();
        this.els.delete(key);
      }
    }
  }
}

/* ---------- Playing a scene ---------- */

/** A scene from the model's JSON, ready to put on the page (a short note instead if it can't be drawn). */
export function renderScene(source: string): HTMLElement {
  let scene: Scene;
  let problems: string[];
  try {
    ({ scene, problems } = parseScene(source));
  } catch (e) {
    return div('scene-error', `This figure couldn’t be drawn: ${(e as Error).message}`);
  }
  return new ScenePlayer(scene, problems).player.root;
}

/** The placeholder shown while the model is still writing a figure. */
export const pendingScene = () => div('scene-pending', 'Drawing a figure…');

class ScenePlayer implements Timeline {
  readonly player: StepPlayer;
  private states: State[];
  private layout: Layout;
  private painter = new Painter();
  private overrides: Record<string, number> = {};
  private sliders = new Map<string, { input: HTMLInputElement; out: HTMLOutputElement }>();

  constructor(
    private scene: Scene,
    problems: string[],
  ) {
    this.states = computeStates(scene);
    this.layout = layoutFor(viewFor(scene, this.states));
    this.painter.setLayout(this.layout);
    if (scene.title) this.painter.svg.setAttribute('aria-label', scene.title);
    const below: HTMLElement[] = [];
    const sliders = this.slidersEl();
    if (sliders) below.push(sliders);
    if (problems.length) below.push(problemsEl(problems));
    this.player = new StepPlayer(this, { title: scene.title, stage: this.painter.svg, below, text: (s) => mathText(s) });
  }

  get steps() {
    return this.scene.steps.length;
  }

  caption(k: number): string {
    return fillText(this.scene.steps[k - 1]?.caption ?? '', envFor(this.scene, paramsAt(this.states[k]!, this.overrides)));
  }

  duration(k: number): number {
    return this.scene.steps[k - 1]?.duration ?? 0;
  }

  /** Values a step sets take over from the sliders. */
  entered(k: number) {
    const st = this.states[k]!;
    for (const p of st.setParams) delete this.overrides[p];
    const params = paramsAt(st, this.overrides);
    for (const [name, s] of this.sliders) {
      s.input.value = String(params[name]);
      s.out.textContent = this.valueText(name, params[name]!);
    }
  }

  draw(k: number, elapsed: number, clock: number) {
    const dur = this.duration(k);
    const prims =
      elapsed >= dur || k === 0
        ? frame(this.scene, this.states, k, k, 1, this.overrides, this.layout)
        : frame(this.scene, this.states, k - 1, k, ease(elapsed / dur), this.overrides, this.layout);
    this.painter.draw(prims, clock);
    return { moving: prims.some((p) => p.kind === 'flow'), empty: prims.every((p) => p.opacity <= 0.002) };
  }

  private slidersEl(): HTMLDivElement | null {
    const entries = Object.entries(this.scene.params).filter(([, p]) => p.min !== undefined && p.max !== undefined);
    if (!entries.length) return null;
    const box = div('scene-sliders');
    for (const [name, p] of entries) {
      const label = document.createElement('label');
      label.append(mathText(p.label ?? name));
      const input = document.createElement('input');
      input.type = 'range';
      input.min = String(p.min);
      input.max = String(p.max);
      input.step = String(p.step ?? (p.max! - p.min!) / 100);
      input.setAttribute('aria-label', p.label ?? name);
      const out = document.createElement('output');
      input.addEventListener('input', () => {
        this.overrides[name] = Number(input.value);
        out.textContent = this.valueText(name, Number(input.value));
        this.player?.redraw();
      });
      label.addEventListener('click', () => input.focus());
      box.append(label, input, out);
      this.sliders.set(name, { input, out });
    }
    return box;
  }

  private valueText(name: string, v: number) {
    const unit = this.scene.params[name]?.unit;
    return `${formatNumber(v)}${unit ? ` ${unit}` : ''}`;
  }
}

function problemsEl(problems: string[]): HTMLElement {
  const d = document.createElement('details');
  d.className = 'scene-problems';
  const s = document.createElement('summary');
  s.textContent = `Some of the figure was left out (${problems.length})`;
  const ul = document.createElement('ul');
  for (const p of problems.slice(0, 20)) {
    const li = document.createElement('li');
    li.textContent = p;
    ul.append(li);
  }
  d.append(s, ul);
  return d;
}

export type { Scene };
