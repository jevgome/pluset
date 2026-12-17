// A zyBooks animation, played in Pluset: the book's own objects, steps and captions (read from
// zyAnimator's XML, src/zyanim/model.ts), drawn the way zyAnimator draws them, as positioned
// elements on a canvas of the book's size, scaled to fit, with Pluset's step player.

import { div, PLAYER_CSS, StepPlayer, type Timeline } from '../scene/stepPlayer';
import { DEFAULTS, looksAt, parseZyAnimation, stepLooks, type ZyAnimation, type ZyLook, type ZyObject } from '../zyanim/model';
import { typeset } from './dom';
import { sanitizeHtml } from './sanitize';

const CSS = `${PLAYER_CSS}
.zy-anim-fit { position: relative; overflow: hidden; }
.zy-anim-canvas { position: absolute; top: 0; left: 0; transform-origin: 0 0; background: #fff; overflow: hidden;
  font-family: arial, sans-serif; font-size: ${DEFAULTS.fontSize}px; line-height: normal; color: rgb(51, 51, 51); }
.zy-anim-obj { position: absolute; box-sizing: content-box; }
.zy-anim-obj img { display: block; width: 100%; height: 100%; }
/* Math sized and placed as zyBooks shows it (measured against its own rendering): inline math
   a little larger than the text, display math (\\[ \\]) smaller, indented and with little space above. */
.zy-anim-obj .katex { font-size: 1.383em; }
.zy-anim-obj .katex-display { margin: 10px 0 10px 18px; text-align: left; }
.zy-anim-obj .katex-display > .katex { font-size: 1.252em; text-align: left; }
.zy-anim-tri { clip-path: polygon(0 50%, 100% 0, 100% 100%); }
.zy-anim-error { margin: 8px 0; padding: 8px 10px; border: 1px dashed #adb5bd; border-radius: 8px; color: #868e96; font-size: 12px; }
`;

/** Adds the player's styles to the page, once. */
function ensureStyles(doc: Document) {
  if (doc.getElementById('pluset-zy-anim-css')) return;
  const style = doc.createElement('style');
  style.id = 'pluset-zy-anim-css';
  style.textContent = CSS;
  doc.head.append(style);
}

/** Text with \( TeX \) typeset (KaTeX, as in the rest of the item). */
function mathEl(text: string): HTMLElement {
  const span = document.createElement('span');
  span.textContent = text;
  typeset(span);
  return span;
}

class ZyPlayer implements Timeline {
  readonly player: StepPlayer;
  private ends: Map<string, ZyLook>[];
  private els = new Map<string, HTMLElement>();
  private canvas: HTMLDivElement;
  private fit: HTMLDivElement;

  constructor(
    private anim: ZyAnimation,
    imageUrl: (id: string) => string | null,
  ) {
    this.ends = stepLooks(anim);
    this.canvas = div('zy-anim-canvas');
    this.canvas.style.width = `${anim.width}px`;
    this.canvas.style.height = `${anim.height}px`;
    for (const o of anim.objects) {
      const el = this.objectEl(o, imageUrl);
      this.els.set(o.id, el);
      this.canvas.append(el);
    }
    this.fit = div('zy-anim-fit', this.canvas);
    this.fit.setAttribute('role', 'img');
    this.fit.setAttribute('aria-label', anim.caption);
    this.player = new StepPlayer(this, { stage: this.fit, text: mathEl });
    // Scaled to the space it has (never above its own size, except when made bigger).
    const resize = () => {
      const stage = this.fit.parentElement;
      if (!stage) return;
      const big = this.player.root.classList.contains('scene--big');
      const w = stage.clientWidth - 8;
      const h = stage.clientHeight - 8;
      const s = Math.max(0.1, big ? Math.min(w / anim.width, h / anim.height) : Math.min(1, w / anim.width));
      this.canvas.style.transform = `scale(${s})`;
      this.fit.style.width = `${anim.width * s}px`;
      this.fit.style.height = `${anim.height * s}px`;
    };
    new ResizeObserver(resize).observe(this.player.root);
  }

  get steps() {
    return this.anim.steps.length;
  }

  caption(k: number) {
    return this.anim.steps[k - 1]?.caption ?? '';
  }

  duration(k: number) {
    return this.anim.steps[k - 1]?.duration ?? 0;
  }

  draw(k: number, elapsed: number) {
    const looks = looksAt(this.anim, this.ends, k, elapsed);
    let empty = true;
    for (const o of this.anim.objects) {
      const look = looks.get(o.id)!;
      const el = this.els.get(o.id)!;
      if (look.opacity > 0.001) empty = false;
      el.style.opacity = String(look.opacity);
      el.style.visibility = look.opacity > 0.001 ? '' : 'hidden';
      el.style.top = `${look.top}px`;
      el.style.left = `${look.left}px`;
      el.style.transform = look.deg ? `rotate(${look.deg}deg)` : '';
      if (o.type === 'triangle') {
        el.style.background = look.background ?? 'rgb(51, 51, 51)';
        continue;
      }
      if (look.width !== null) el.style.width = `${look.width}px`;
      if (look.height !== null) el.style.height = `${look.height}px`;
      el.style.backgroundColor = look.background ?? '';
      el.style.borderColor = look.border ?? '';
    }
    return { moving: false, empty };
  }

  private objectEl(o: ZyObject, imageUrl: (id: string) => string | null): HTMLElement {
    const el = div('zy-anim-obj');
    const s = o.style;
    if (o.type === 'triangle') {
      el.classList.add('zy-anim-tri');
      el.style.width = el.style.height = `${DEFAULTS.triangle}px`;
      return el;
    }
    // Borders: as written; a box that doesn't say has a thin solid one.
    const width = s['border-width'] ?? (o.type === 'box' ? '2px' : '0px');
    const style = s['border-style'] || (o.type === 'box' ? 'solid' : 'none');
    el.style.borderWidth = width;
    el.style.borderStyle = style;
    for (const k of ['border-radius', 'padding-left', 'padding-right', 'padding-top', 'padding-bottom', 'color', 'font-weight', 'font-family', 'font-size', 'font-style', 'line-height', 'text-align']) {
      if (s[k]) el.style.setProperty(k, s[k]);
    }
    if (o.type === 'image') {
      const url = o.imageId ? imageUrl(o.imageId) : null;
      if (url) {
        const img = document.createElement('img');
        img.src = url;
        img.alt = o.name;
        img.draggable = false;
        el.append(img);
      }
    } else if (o.type === 'text') {
      // HTML only if it has tags: otherwise a "<" in a formula would be taken for one.
      if (/<\/?[a-z][^>]*>/i.test(o.text)) el.append(sanitizeHtml(o.text));
      else el.textContent = o.text;
      typeset(el);
    }
    return el;
  }
}

/** A zyBooks animation from its zyAnimator XML, with its controls (a short note if it can't be read). */
export function zyAnimationEl(xml: string, imageUrl: (id: string) => string | null): HTMLElement {
  ensureStyles(document);
  try {
    return new ZyPlayer(parseZyAnimation(xml), imageUrl).player.root;
  } catch (e) {
    return div('zy-anim-error', `This animation couldn’t be played here (${(e as Error).message}); its description is below.`);
  }
}
