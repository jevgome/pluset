// A player for anything shown in steps: Pluset's own figures (scenes) and zyBooks' animations.
// Back, play/pause, next, jump to any step, replay a step, speed, bigger; the arrow keys and
// Space work when it has focus. What is drawn, and how, is up to the timeline it plays.

/** What a player plays. Steps are numbered 1…steps; 0 is before the first. */
export interface Timeline {
  readonly steps: number;
  /** Step k's caption (text, with \( TeX \)). */
  caption(k: number): string;
  /** Seconds the change into step k takes, at normal speed. */
  duration(k: number): number;
  /**
   * Draws step k, `elapsed` seconds into the change that leads to it (Infinity: finished).
   * `clock`: seconds since the player started, for things that keep moving. Says whether
   * something keeps moving (so it's redrawn every frame) and whether nothing is visible.
   */
  draw(k: number, elapsed: number, clock: number): { moving: boolean; empty: boolean };
  /** Called on arriving at step k (and at the start). */
  entered?(k: number): void;
}

export interface PlayerParts {
  /** Shown above the drawing. */
  title?: string;
  /** The drawing. */
  stage: Element;
  /** Shown below the controls (sliders, notes). */
  below?: HTMLElement[];
  /** Text with \( TeX \) as nodes, for the title and captions. */
  text(s: string): Node;
}

const SVG = 'http://www.w3.org/2000/svg';

export const ICONS = {
  play: 'M8 5v14l11-7z',
  pause: 'M7 5h4v14H7zM13 5h4v14h-4z',
  back: 'M6 6h2v12H6zM9.5 12L18 6v12z',
  next: 'M16 6h2v12h-2zM6 6l8.5 6L6 18z',
  restart: 'M5 6h2v12H5zM8 12l6-6v12zM14 12l6-6v12z',
  replay: 'M12 5V2L7 6l5 4V7a5 5 0 1 1-5 5H5a7 7 0 1 0 7-7z',
  expand: 'M4 4h6v2H6v4H4zM14 4h6v6h-2V6h-4zM4 14h2v4h4v2H4zM18 14h2v6h-6v-2h4z',
  shrink: 'M8 4h2v6H4V8h4zM14 4h2v4h4v2h-6zM4 14h6v6H8v-4H4zM14 14h6v2h-4v4h-2z',
};

export function icon(d: string): SVGSVGElement {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS(SVG, 'path');
  p.setAttribute('d', d);
  svg.append(p);
  return svg;
}

export function button(label: string, d: string, cls = ''): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.title = label;
  b.setAttribute('aria-label', label);
  if (cls) b.className = cls;
  b.append(icon(d));
  return b;
}

export function div(cls: string, ...children: (Node | string)[]): HTMLDivElement {
  const d = document.createElement('div');
  d.className = cls;
  d.append(...children);
  return d;
}

export const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/** The player's look. Colours come from the --sc-* variables, which follow light and dark themes. */
export const PLAYER_CSS = `
.scene { --sc-fg: #1f2328; --sc-muted: #6b7280; --sc-bg: #ffffff; --sc-blue: #2563eb; --sc-red: #dc2626; --sc-green: #16a34a;
  --sc-orange: #ea580c; --sc-purple: #7c3aed; --sc-teal: #0d9488; --sc-yellow: #ca8a04; --sc-pink: #db2777; --sc-gray: #9ca3af;
  --sc-line: #dee2e6; --sc-accent: #3b5bdb;
  margin: 8px 0; border: 1px solid var(--sc-line); border-radius: 8px; background: var(--sc-bg); color: var(--sc-fg);
  font: 13px/1.4 system-ui, sans-serif; outline: none; display: flex; flex-direction: column; overflow: hidden; }
.scene:focus-visible { box-shadow: 0 0 0 2px #4dabf7; }
@media (prefers-color-scheme: dark) {
  .scene { --sc-fg: #e6e6e6; --sc-muted: #9aa0a6; --sc-bg: #1f1f22; --sc-blue: #60a5fa; --sc-red: #f87171; --sc-green: #4ade80;
    --sc-orange: #fb923c; --sc-purple: #a78bfa; --sc-teal: #2dd4bf; --sc-yellow: #facc15; --sc-pink: #f472b6; --sc-gray: #6b7280;
    --sc-line: #3a3a40; --sc-accent: #91a7ff; }
}
.scene--big { position: fixed; inset: 4vh 4vw; z-index: 2147483550; margin: 0; box-shadow: 0 10px 40px rgba(0,0,0,.45); }
.scene-title { font-weight: 600; padding: 7px 10px 0; }
.scene-corner { position: absolute; top: 4px; right: 4px; border: none; background: color-mix(in srgb, var(--sc-bg) 80%, transparent); color: var(--sc-muted); padding: 4px; border-radius: 5px; cursor: pointer; opacity: .6; }
.scene-corner:hover, .scene:focus-within .scene-corner { opacity: 1; color: var(--sc-fg); }
.scene-corner svg { width: 16px; height: 16px; fill: currentColor; display: block; }
.scene-start { position: absolute; inset: 0; margin: auto; width: 56px; height: 56px; border-radius: 50%; border: none; cursor: pointer;
  background: var(--sc-accent); color: #fff; box-shadow: 0 2px 10px rgba(0,0,0,.25); display: flex; align-items: center; justify-content: center; }
.scene-start[hidden] { display: none; }
.scene-start:hover { filter: brightness(1.1); }
.scene-start svg { width: 30px; height: 30px; fill: currentColor; margin-left: 3px; }
.scene-stage { position: relative; flex: 1; min-height: 0; display: flex; align-items: center; justify-content: center; padding: 4px; }
.scene-caption { display: flex; gap: 8px; align-items: flex-start; padding: 6px 10px; border-top: 1px solid var(--sc-line); min-height: 2.6em; }
.scene-caption .count { flex: none; font-size: 11px; font-weight: 600; color: var(--sc-muted); padding-top: 2px; }
.scene-caption .words { flex: 1; }
.scene-bar { display: flex; align-items: center; gap: 2px; padding: 4px 6px; border-top: 1px solid var(--sc-line); flex-wrap: wrap; }
.scene-bar button, .scene-caption button { font: 600 12px/1 system-ui, sans-serif; border: none; background: none; color: var(--sc-fg); padding: 5px 6px; border-radius: 5px; cursor: pointer; display: flex; align-items: center; gap: 4px; }
.scene-bar button:hover:not(:disabled), .scene-caption button:hover:not(:disabled) { background: color-mix(in srgb, var(--sc-fg) 10%, transparent); }
.scene-bar button:disabled, .scene-caption button:disabled { opacity: .35; cursor: default; }
.scene-bar button.play { color: var(--sc-accent); }
.scene-caption button { padding: 2px 4px; flex: none; }
.scene-caption svg { width: 15px; height: 15px; fill: currentColor; display: block; }
.scene-bar svg { width: 18px; height: 18px; fill: currentColor; display: block; }
.scene-dots { flex: 1; display: flex; align-items: center; gap: 3px; flex-wrap: wrap; padding: 0 6px; min-width: 60px; }
.scene-dots button { width: 14px; height: 14px; padding: 0; justify-content: center; }
.scene-dots button::after { content: ''; width: 8px; height: 8px; border-radius: 50%; background: var(--sc-line); }
.scene-dots button.done::after { background: color-mix(in srgb, var(--sc-accent) 45%, var(--sc-line)); }
.scene-dots button.now::after { background: var(--sc-accent); transform: scale(1.25); }
.scene-dots input { width: 100%; }
`;

export class StepPlayer {
  readonly root = div('scene');
  private k = 0;
  private anim: { to: number; start: number; speed: number } | null = null;
  private playing = false;
  private hold: ReturnType<typeof setTimeout> | null = null;
  private speed = 1;
  private looping = false;
  private moving = false;
  private clock0 = performance.now();
  private caption = div('words');
  private count = div('count');
  private playBtn?: HTMLButtonElement;
  private backBtn?: HTMLButtonElement;
  private nextBtn?: HTMLButtonElement;
  private replayBtn = button('Replay this step (R)', ICONS.replay);
  /** A big play button over the drawing while there's nothing to see yet. */
  private startBtn = button('Play', ICONS.play, 'scene-start');
  private dots: HTMLButtonElement[] = [];
  private scrub?: HTMLInputElement;
  private expandBtn: HTMLButtonElement;

  constructor(
    private tl: Timeline,
    private parts: PlayerParts,
  ) {
    this.root.tabIndex = 0;
    if (parts.title) this.root.append(div('scene-title', parts.text(parts.title)));
    const stage = div('scene-stage', parts.stage);
    this.root.append(stage);
    this.expandBtn = button('Bigger', ICONS.expand);
    this.expandBtn.addEventListener('click', () => this.toggleBig());
    if (tl.steps) {
      this.replayBtn.addEventListener('click', () => this.replay());
      this.startBtn.addEventListener('click', () => this.togglePlay());
      stage.append(this.startBtn);
      this.root.append(div('scene-caption', this.count, this.caption, this.replayBtn), this.controls());
    } else {
      this.expandBtn.className = 'scene-corner';
      stage.append(this.expandBtn);
    }
    for (const b of parts.below ?? []) this.root.append(b);
    this.root.addEventListener('keydown', (e) => this.onKey(e));
    this.root.addEventListener('pointerenter', () => this.loop());
    this.entered();
    this.paint();
  }

  /** Draws again (after something outside the timeline changed, such as a slider). */
  redraw() {
    if (!this.anim) this.paint();
  }

  /** The step shown (or being changed to). */
  get step() {
    return this.anim?.to ?? this.k;
  }

  private controls(): HTMLDivElement {
    const steps = this.tl.steps;
    const restart = button('Start over (Home)', ICONS.restart);
    this.backBtn = button('Back a step (←)', ICONS.back);
    this.playBtn = button('Play (Space)', ICONS.play, 'play');
    this.nextBtn = button('Next step (→)', ICONS.next);
    restart.addEventListener('click', () => this.jump(0));
    this.backBtn.addEventListener('click', () => this.back());
    this.playBtn.addEventListener('click', () => this.togglePlay());
    this.nextBtn.addEventListener('click', () => this.next());
    const dots = div('scene-dots');
    if (steps <= 16) {
      for (let i = 1; i <= steps; i++) {
        const d = document.createElement('button');
        d.type = 'button';
        d.title = `Step ${i}`;
        d.setAttribute('aria-label', `Go to step ${i}`);
        d.addEventListener('click', () => this.jump(i));
        this.dots.push(d);
        dots.append(d);
      }
    } else {
      this.scrub = document.createElement('input');
      this.scrub.type = 'range';
      this.scrub.min = '0';
      this.scrub.max = String(steps);
      this.scrub.step = '1';
      this.scrub.setAttribute('aria-label', 'Step');
      this.scrub.addEventListener('input', () => this.jump(Number(this.scrub!.value)));
      dots.append(this.scrub);
    }
    const speed = document.createElement('button');
    speed.type = 'button';
    speed.title = 'Speed';
    speed.textContent = '1×';
    const speeds = [1, 1.5, 2, 0.5];
    speed.addEventListener('click', () => {
      this.speed = speeds[(speeds.indexOf(this.speed) + 1) % speeds.length]!;
      speed.textContent = `${this.speed}×`;
    });
    return div('scene-bar', restart, this.backBtn, this.playBtn, this.nextBtn, dots, speed, this.expandBtn);
  }

  /** After arriving at a step: caption and controls follow. */
  private entered() {
    this.tl.entered?.(this.k);
    const n = this.tl.steps;
    if (!n) return;
    const words = this.k === 0 ? 'Press play to start, or step through with →.' : this.tl.caption(this.k);
    this.caption.replaceChildren(this.parts.text(words));
    this.count.textContent = this.k === 0 ? 'Start' : `${this.k} / ${n}`;
    this.dots.forEach((d, i) => {
      d.classList.toggle('now', i + 1 === this.k);
      d.classList.toggle('done', i + 1 < this.k);
    });
    if (this.scrub) this.scrub.value = String(this.k);
    this.backBtn!.disabled = this.k === 0 && !this.anim;
    this.nextBtn!.disabled = this.k === n;
    this.replayBtn.disabled = this.k === 0;
    this.updatePlay();
  }

  private updatePlay() {
    if (!this.playBtn) return;
    const end = this.k === this.tl.steps && !this.anim;
    const label = this.playing ? 'Pause (Space)' : end ? 'Play again (Space)' : 'Play (Space)';
    this.playBtn.replaceChildren(icon(this.playing ? ICONS.pause : end ? ICONS.replay : ICONS.play));
    this.playBtn.title = label;
    this.playBtn.setAttribute('aria-label', label);
  }

  /** Starts the change from the current step to the next. */
  private advance() {
    if (this.k >= this.tl.steps) return;
    this.anim = { to: this.k + 1, start: performance.now(), speed: reducedMotion() ? Infinity : this.speed };
    this.backBtn!.disabled = false;
    this.paint();
  }

  /** Ends the running change at once, at the step it was going to. */
  private finish() {
    if (!this.anim) return;
    this.k = this.anim.to;
    this.anim = null;
    this.entered();
  }

  next() {
    this.stop();
    this.finish();
    this.advance();
  }

  back() {
    this.stop();
    if (this.anim) this.anim = null; // stay on the step it was leaving
    else if (this.k > 0) this.k--;
    this.entered();
    this.paint();
  }

  jump(k: number) {
    this.stop();
    this.anim = null;
    this.k = Math.max(0, Math.min(this.tl.steps, k));
    this.entered();
    this.paint();
  }

  /** Plays the change into the current step again. */
  replay() {
    const k = this.step;
    if (k === 0) return;
    this.stop();
    this.anim = null;
    this.k = k - 1;
    this.entered();
    this.advance();
  }

  togglePlay() {
    if (this.playing) return this.stop();
    if (this.k === this.tl.steps && !this.anim) this.jump(0);
    this.playing = true;
    this.updatePlay();
    if (!this.anim) this.advance();
  }

  private stop() {
    this.playing = false;
    if (this.hold) clearTimeout(this.hold);
    this.hold = null;
    this.updatePlay();
  }

  /** While playing, how long a step stays before the next: time to read its caption. */
  private holdTime(): number {
    const words = this.tl.caption(this.k).split(/\s+/).length;
    return (Math.min(9, Math.max(1.8, 1 + words * 0.28)) * 1000) / this.speed;
  }

  private onKey(e: KeyboardEvent) {
    const n = this.tl.steps;
    const big = this.root.classList.contains('scene--big');
    const keys: Record<string, () => void> = {
      ...(big ? { Escape: () => this.toggleBig() } : {}),
      ...(n ? { ArrowRight: () => this.next(), ArrowLeft: () => this.back(), ' ': () => this.togglePlay(), Home: () => this.jump(0), End: () => this.jump(n), r: () => this.replay() } : {}),
    };
    const run = keys[e.key];
    if (!run) return;
    e.preventDefault();
    e.stopPropagation();
    run();
  }

  private toggleBig() {
    const big = this.root.classList.toggle('scene--big');
    this.expandBtn.replaceChildren(icon(big ? ICONS.shrink : ICONS.expand));
    this.expandBtn.title = big ? 'Smaller (Esc)' : 'Bigger';
    this.expandBtn.setAttribute('aria-label', this.expandBtn.title);
    this.root.focus();
  }

  /** Draws the current moment. */
  private paint(now = performance.now()) {
    let k = this.k;
    let elapsed = Infinity;
    if (this.anim) {
      elapsed = ((now - this.anim.start) / 1000) * this.anim.speed;
      if (elapsed >= this.tl.duration(this.anim.to)) {
        this.finish();
        k = this.k;
        elapsed = Infinity;
        if (this.playing) {
          if (this.k < this.tl.steps) this.hold = setTimeout(() => this.playing && this.advance(), this.holdTime());
          else this.stop();
        }
      } else k = this.anim.to;
    }
    const { moving, empty } = this.tl.draw(k, elapsed, reducedMotion() ? 0 : (now - this.clock0) / 1000);
    this.moving = moving;
    this.startBtn.hidden = !(this.k === 0 && !this.anim && !this.playing && empty);
    if (this.moving || this.anim) this.loop();
  }

  /** Redraws every frame while something moves (and the player is on the page). */
  private loop() {
    if (this.looping) return;
    this.looping = true;
    requestAnimationFrame((now) => {
      this.looping = false;
      if (!this.root.isConnected) return;
      if (this.anim || this.moving) this.paint(now);
    });
  }
}
