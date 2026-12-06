// "Ask about a selection": a small Ask button (and a keyboard shortcut) that lets the
// student drag a box around any part of the page, or just start typing to ask about the
// whole page, then ask a question about it. The service worker screenshots the box (or the
// view) and asks the AI; the text and formulas are read from the page too (the only input
// for text-only models), and for the whole page, the files attached to it. Used on zyBooks
// and HuskyCT pages (content scripts) and in the app; lives in a shadow root so neither
// page's styles or handlers interfere.

import { watchAiEnabled } from '../ai/enabled';
import { prefs } from '../core/prefs';
import { answerSoFar, fileLinks, pageText, readRegion, renderAnswer, type Box } from './dom';
import {
  type AskCapture,
  type AskFiles,
  type AskQuestion,
  type AskTurn,
  type CaptureResponse,
  type FilesResponse,
  type PageFile,
} from './messages';

const HOST_CLASS = 'pluset-ask';
const IGNORE = `.${HOST_CLASS}, .pluset-answer`;

/** A bright yellow crosshair with a dark outline, so it stays visible on the dimmed page and on light areas alike. */
const CROSSHAIR = (() => {
  const lines = 'M16 2v11M16 19v11M2 16h11M19 16h11';
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32"><path d="${lines}" stroke="#000" stroke-width="4" stroke-linecap="round"/><path d="${lines}" stroke="#ffd43b" stroke-width="2" stroke-linecap="round"/><circle cx="16" cy="16" r="2" fill="#ffd43b" stroke="#000"/></svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}") 16 16, crosshair`;
})();

/** Where Ask remembers whether to send the page's text and files (default: yes). */
const INCLUDE_KEY = 'ask:includePage';
/** Where the Ask window was last dragged to (left/top in pixels), used for the next one. */
const POSITION_KEY = 'ask:position';
type Position = { left: number; top: number };

const CSS = `
:host { all: initial; }
* { box-sizing: border-box; }
.launch { position: fixed; right: 18px; bottom: 18px; z-index: 2147483000; display: flex; align-items: center; gap: 6px;
  font: 600 13px/1 system-ui, sans-serif; padding: 9px 13px; border-radius: 999px; border: 1px solid #3b5bdb;
  background: #3b5bdb; color: #fff; cursor: pointer; box-shadow: 0 2px 8px rgba(0,0,0,.25); }
.launch:hover { background: #364fc7; }
:host([class$="-button"]) .launch { position: static; display: inline-flex; margin: 0 0 12px; }
.launch kbd { font: 500 11px/1 system-ui, sans-serif; opacity: .8; }
.layer { position: fixed; inset: 0; z-index: 2147483600; cursor: ${CROSSHAIR}; background: rgba(0,0,0,.25); touch-action: none; }
.layer.dragging { background: transparent; }
.box { position: fixed; border: 2px solid #4dabf7; box-shadow: 0 0 0 99999px rgba(0,0,0,.35); pointer-events: none; }
.tip { position: fixed; top: 14px; left: 50%; transform: translateX(-50%); z-index: 2147483601; pointer-events: none;
  font: 600 13px/1.3 system-ui, sans-serif; color: #fff; background: rgba(20,20,25,.9); padding: 8px 12px; border-radius: 8px; }
.pop { position: fixed; z-index: 2147483500; width: min(460px, calc(100vw - 24px)); max-height: min(78vh, 720px);
  display: flex; flex-direction: column; font: 14px/1.5 system-ui, sans-serif; color: #1a1b1e; background: #fff;
  border: 1px solid #ced4da; border-radius: 10px; box-shadow: 0 8px 30px rgba(0,0,0,.25); }
.head { display: flex; align-items: center; gap: 8px; padding: 8px 10px; border-bottom: 1px solid #e9ecef; cursor: move; user-select: none; }
.head strong { flex: 1; font-size: 13px; }
.icon { font: 600 16px/1 system-ui, sans-serif; border: none; background: none; color: #868e96; cursor: pointer; padding: 2px 6px; border-radius: 4px; }
.icon:hover { background: #f1f3f5; color: #1a1b1e; }
.body { overflow-y: auto; padding: 10px 12px; display: flex; flex-direction: column; gap: 10px; }
.shot { max-width: 100%; max-height: 140px; object-fit: contain; align-self: flex-start; border: 1px solid #dee2e6; border-radius: 4px; }
.muted { color: #868e96; font-size: 12px; }
details summary { cursor: pointer; font-size: 12px; color: #495057; }
details pre { white-space: pre-wrap; font: 12px/1.4 ui-monospace, monospace; background: #f8f9fa; padding: 6px 8px; border-radius: 4px; max-height: 160px; overflow: auto; margin: 4px 0 0; }
.q { font-weight: 600; background: #edf2ff; border-radius: 8px; padding: 6px 9px; white-space: pre-wrap; }
.a p { margin: 0 0 .5em; } .a p:last-child { margin-bottom: 0; }
.a ul, .a ol { margin: .2em 0 .5em; padding-left: 1.3em; }
.math { font-size: 1.12em; }
.math--display { display: block; margin: 6px 0; overflow-x: auto; }
.icon svg { display: block; }
.error { color: #c92a2a; font-size: 13px; white-space: pre-wrap; }
.thinking::after { content: ' …'; }
.foot { border-top: 1px solid #e9ecef; padding: 8px 10px; display: flex; flex-direction: column; gap: 6px; }
textarea { font: 14px/1.4 system-ui, sans-serif; width: 100%; min-height: 54px; max-height: 160px; resize: vertical; padding: 6px 8px;
  border: 1px solid #ced4da; border-radius: 6px; color: inherit; background: inherit; }
textarea:focus { outline: 2px solid #4dabf7; outline-offset: 0; }
.actions { display: flex; gap: 8px; align-items: center; }
.actions .muted { flex: 1; }
.btn { font: 600 13px/1 system-ui, sans-serif; padding: 7px 12px; border-radius: 6px; border: 1px solid #3b5bdb; background: #3b5bdb; color: #fff; cursor: pointer; }
.btn.secondary { background: transparent; color: #3b5bdb; }
.btn:not(:disabled):hover { background: #364fc7; border-color: #364fc7; }
.btn.secondary:not(:disabled):hover { background: #edf2ff; }
.btn:not(:disabled):active, .launch:active, .icon:active { transform: translateY(1px) scale(0.97); }
.btn, .launch, .icon { transition: background-color .12s, transform .06s; }
.btn:disabled { opacity: .55; cursor: default; }
.switch { display: flex; align-items: center; gap: 8px; font-size: 12px; color: #495057; cursor: pointer; user-select: none; }
.switch input { appearance: none; margin: 0; flex: none; width: 30px; height: 17px; border-radius: 999px; background: #adb5bd; position: relative; cursor: pointer; transition: background-color .15s; }
.switch input::after { content: ''; position: absolute; top: 2px; left: 2px; width: 13px; height: 13px; border-radius: 50%; background: #fff; transition: transform .15s; }
.switch input:checked { background: #3b5bdb; }
.switch input:checked::after { transform: translateX(13px); }
.switch input:focus-visible { outline: 2px solid #4dabf7; outline-offset: 2px; }
.switch input:disabled, .switch.locked { opacity: .6; cursor: default; }
@media (prefers-color-scheme: dark) {
  .pop { background: #1f1f22; color: #e9ecef; border-color: #3a3a40; }
  .head, .foot { border-color: #333; }
  .icon:hover { background: #2c2c31; color: #fff; }
  .q { background: #263159; }
  details summary { color: #adb5bd; }
  details pre { background: #2a2a2f; }
  .switch { color: #ced4da; }
  textarea { border-color: #444; }
  .btn.secondary { color: #91a7ff; border-color: #91a7ff; }
}
`;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', ...children: (Node | string | null)[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  for (const c of children) if (c !== null) e.append(c);
  return e;
}

/** A crosshair-in-a-box "select" icon (an SVG, since symbol glyphs aren't in every font). */
function selectIcon(size = 14): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('aria-hidden', 'true');
  for (const d of ['M4 8V4h4', 'M16 4h4v4', 'M20 16v4h-4', 'M8 20H4v-4', 'M12 9v6', 'M9 12h6']) {
    const path = document.createElementNS(ns, 'path');
    path.setAttribute('d', d);
    svg.append(path);
  }
  return svg;
}

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));
/** Waits until the page has repainted without our selection layer (rAF can stall in background tabs, so also a timeout). */
const frames = () =>
  Promise.race([
    new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 30)))),
    new Promise<void>((r) => setTimeout(r, 150)),
  ]);

/** What Ask needs from where it runs: the extension (chromeBackend.ts) or the Obsidian plugin. */
export interface AskBackend {
  /** The keyboard shortcut that starts Ask, shown on its button ("" if none). */
  shortcut(): Promise<string>;
  /** Added to the button's tooltip when there's no shortcut. */
  noShortcutHint?: string;
  /** A screenshot of part of the window (viewport coordinates). */
  capture(req: AskCapture): Promise<CaptureResponse>;
  /** The text of the files attached to the page (for a question about the whole page), where they can be read. */
  files?(req: AskFiles): Promise<FilesResponse>;
  /** Asks `q`; `onText` gets the whole answer so far each time a piece arrives. `cancel` stops it. */
  ask(q: AskQuestion, onText: (soFar: string) => void): { done: Promise<{ answer: string; model: string }>; cancel: () => void };
  /** Calls `start` when Ask's keyboard shortcut is pressed. */
  onStart?(start: () => void): void;
  /** The title and address of what's being asked about (default: the page's). */
  page?(): { title: string; url: string };
}

export interface AskOptions {
  /** Show the Ask button (default true); without it, Ask starts only from the keyboard shortcut. */
  button?: boolean;
  /** Look for files attached to the page when asking about all of it (default true: HuskyCT and zyBooks). */
  files?: boolean;
}

/** A running Ask overlay. */
export interface AskHandle {
  /** Starts a selection, as the button does. */
  select(): void;
  /** Shows or hides the Ask button. */
  showButton(on: boolean): void;
  /** Puts the Ask button in the page, right after `after` (where it scrolls with the page); null puts it back at the bottom right. */
  putButton(after: Element | null): void;
  /** Removes it from the page. */
  dispose(): void;
}

export function startAskWith(backend: AskBackend, opts: AskOptions = {}): AskHandle | null {
  if (document.querySelector(`.${HOST_CLASS}`)) return null;
  const host = document.createElement('div');
  host.className = HOST_CLASS;
  // Keep the page's own handlers (zyBooks keyboard shortcuts, click handlers) out of our UI.
  for (const type of ['click', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'keydown', 'keyup', 'keypress', 'wheel']) {
    host.addEventListener(type, (e) => e.stopPropagation());
  }
  const root = host.attachShadow({ mode: 'open' });
  root.append(el('style', '', CSS));
  document.documentElement.append(host);

  const kbd = el('kbd', '');
  kbd.hidden = true;
  const launch = el('button', 'launch', selectIcon(), 'Ask', kbd);
  launch.type = 'button';
  launch.title = 'Select part of the page, or type to ask about the whole page';
  // The shortcut Chrome actually set (none if it clashed with one of Chrome's own).
  void backend
    .shortcut()
    .then((key) => {
      kbd.textContent = key || '';
      kbd.hidden = !key;
      if (!key && backend.noShortcutHint) launch.title += `. ${backend.noShortcutHint}`;
    })
    .catch(() => {});
  launch.addEventListener('click', () => void select());
  let buttonOn = opts.button !== false;
  const showLaunch = () => (launch.style.display = buttonOn ? '' : 'none');
  showLaunch();
  root.append(launch);

  // In the page instead (putButton): its own host there, so the page's styles stay out of it.
  let inline: { host: HTMLElement; root: ShadowRoot } | null = null;

  // Hidden, and the shortcut ignored, while AI is turned off in AI settings.
  let off = false;
  watchAiEnabled((on) => {
    off = !on;
    host.style.display = on ? '' : 'none';
    if (inline) inline.host.style.display = on ? 'block' : 'none';
    if (off) closePopup();
  });

  // Where the student last dragged the window: loaded now, so it opens there without a jump.
  let savedPosition: Position | null = null;
  const readPosition = (v: unknown) => {
    const p = v as Partial<Position> | undefined;
    savedPosition = p && Number.isFinite(p.left) && Number.isFinite(p.top) ? { left: p.left!, top: p.top! } : null;
  };
  void prefs()
    .get(POSITION_KEY)
    .then(readPosition, () => {});
  prefs().watch(POSITION_KEY, readPosition);

  let popup: HTMLElement | null = null;
  /** Stops the question the popup is waiting on, if any. */
  let cancelAsk: (() => void) | null = null;
  const closePopup = () => {
    cancelAsk?.();
    cancelAsk = null;
    popup?.remove();
    popup = null;
  };
  let selecting = false;

  /**
   * Lets the student drag a box; resolves with it (viewport coordinates), with what they typed
   * if they started typing instead (a question about the whole page; `send` if they pressed
   * Enter to ask about it with no question), or null if cancelled.
   */
  function dragBox(): Promise<Box | { typed: string; send?: boolean } | null> {
    return new Promise((resolve) => {
      const layer = el('div', 'layer');
      const tip = el('div', 'tip', 'Drag a box around what you have a question about, or start typing to ask about the whole page · Enter to just explain the page · Esc to cancel');
      const box = el('div', 'box');
      let start: { x: number; y: number } | null = null;
      let current: Box | null = null;
      const finish = (b: Box | { typed: string; send?: boolean } | null) => {
        layer.remove();
        tip.remove();
        window.removeEventListener('keydown', onKey, true);
        resolve(b);
      };
      const onKey = (e: KeyboardEvent) => {
        const typed = e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey && !start;
        const enter = e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey && !start;
        if (e.key !== 'Escape' && !typed && !enter) return;
        e.preventDefault();
        e.stopPropagation();
        finish(enter ? { typed: '', send: true } : typed ? { typed: e.key } : null);
      };
      layer.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        layer.setPointerCapture(e.pointerId);
        start = { x: e.clientX, y: e.clientY };
        layer.classList.add('dragging');
        layer.append(box);
      });
      layer.addEventListener('pointermove', (e) => {
        if (!start) return;
        current = {
          left: Math.min(start.x, e.clientX),
          top: Math.min(start.y, e.clientY),
          width: Math.abs(e.clientX - start.x),
          height: Math.abs(e.clientY - start.y),
        };
        Object.assign(box.style, { left: `${current.left}px`, top: `${current.top}px`, width: `${current.width}px`, height: `${current.height}px` });
      });
      layer.addEventListener('pointerup', () => finish(current && current.width > 8 && current.height > 8 ? current : null));
      window.addEventListener('keydown', onKey, true);
      root.append(layer, tip);
    });
  }

  /** Collects what's typed from `first` on, until the question box is there to take it. */
  function keepTyping(first: string): { stop: () => string } {
    let text = first;
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key.length === 1) text += e.key;
      else if (e.key === 'Backspace') text = text.slice(0, -1);
      else return;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener('keydown', onKey, true);
    return {
      stop: () => {
        window.removeEventListener('keydown', onKey, true);
        return text;
      },
    };
  }

  async function select() {
    if (selecting || off) return;
    selecting = true;
    closePopup();
    launch.hidden = true;
    let typing: { stop: () => string } | null = null;
    try {
      const picked = await dragBox();
      if (!picked) return;
      const whole = 'typed' in picked;
      if (whole && !picked.send) typing = keepTyping(picked.typed);
      await frames(); // let the selection layer disappear before the screenshot
      const box: Box = whole ? { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight } : picked;
      const region = readRegion(box, IGNORE);
      // The whole page: all its text, and the files attached to it (read while the question is typed).
      let files: Promise<FilesResponse> | undefined;
      if (whole) region.context = pageText(IGNORE);
      if (whole && opts.files !== false && backend.files) {
        const req: AskFiles = { type: 'pluset:ask:files', url: location.href, links: fileLinks() };
        files = backend.files(req).catch((e): FilesResponse => ({ ok: false, error: errorText(e) }));
      }
      const capture: AskCapture = { type: 'pluset:ask:capture', box, viewportWidth: window.innerWidth };
      const shot = await Promise.race([
        backend.capture(capture).catch((e): CaptureResponse => ({ ok: false, error: errorText(e) })),
        new Promise<CaptureResponse>((r) => setTimeout(() => r({ ok: false, error: 'the screenshot took too long' }), 5000)),
      ]);
      openPopup(box, shot.ok ? shot.image : null, region, shot.ok ? null : shot.error, whole ? { typed: typing?.stop() ?? '', files, send: picked.send } : null);
    } finally {
      typing?.stop();
      launch.hidden = false;
      selecting = false;
    }
  }

  function openPopup(
    box: Box,
    image: string | null,
    region: ReturnType<typeof readRegion>,
    shotError: string | null,
    whole: { typed: string; files?: Promise<FilesResponse>; send?: boolean } | null,
  ) {
    const history: AskTurn[] = [];
    const close = el('button', 'icon', '×');
    close.title = 'Close';
    const reselect = el('button', 'icon', selectIcon(16));
    reselect.title = 'Select something else';
    const head = el('div', 'head', el('strong', '', whole ? 'Ask about this page' : 'Ask about this'), reselect, close);
    const textDetails = !whole && region.text ? el('details', '', el('summary', '', 'Text read from your selection'), el('pre', '', region.text)) : null;
    const thread = el('div', '');
    thread.style.cssText = 'display:flex;flex-direction:column;gap:10px';
    const body = el(
      'div',
      'body',
      image
        ? Object.assign(el('img', 'shot'), { src: image, alt: whole ? 'The page' : 'Your selection' })
        : el('div', 'muted', `No screenshot (${shotError ?? 'unavailable'}). Using the text ${whole ? 'on the page' : 'inside your selection'}.`),
      textDetails,
      thread,
    );
    // The page's files: read in the background, listed once they are.
    const filesNote = el('div', '', whole?.files ? el('div', 'muted thinking', 'Reading the files attached to this page') : null);
    let pageFiles: PageFile[] | undefined;
    const filesReady = whole?.files?.then((res) => {
      pageFiles = res.ok ? res.files : [];
      const read = pageFiles.filter((f) => f.text);
      const failed = pageFiles.filter((f) => !f.text);
      const lines = [...read.map((f) => `✓ ${f.name}`), ...failed.map((f) => `✗ ${f.name}: ${f.error ?? 'couldn’t be read'}`)];
      filesNote.replaceChildren(
        !res.ok
          ? el('div', 'muted', `Couldn’t look for attached files (${res.error}).`)
          : lines.length
            ? el('details', '', el('summary', '', read.length ? `Read ${read.length} attached file${read.length === 1 ? '' : 's'}` : 'Couldn’t read the attached files'), el('pre', '', lines.join('\n')))
            : el('div', 'muted', 'No attached files found on this page.'),
      );
    });
    if (whole?.files) body.insertBefore(filesNote, thread);
    const input = el('textarea');
    input.placeholder = 'What would you like explained? (or just press Enter)';
    const askBtn = el('button', 'btn', 'Ask');
    const hint = el('span', 'muted', 'Enter to ask · Shift+Enter for a new line');
    // Send the page's text (and its files) along with the screenshot, or the screenshot alone.
    // Remembered between questions; without a screenshot there's only the text, so it stays on.
    const include = el('input');
    include.type = 'checkbox';
    include.checked = true;
    const includeLabel = el('label', 'switch', include, el('span', '', whole ? 'Include the page’s text and attached files' : 'Include the text from the page'));
    const showIncluded = () => {
      if (textDetails) textDetails.hidden = !include.checked;
      filesNote.hidden = !include.checked;
    };
    const includeReady = image
      ? prefs()
          .get(INCLUDE_KEY)
          .then((saved) => {
            include.checked = saved !== false;
            showIncluded();
          })
          .catch(() => {})
      : Promise.resolve();
    if (!image) {
      include.disabled = true;
      includeLabel.classList.add('locked');
      includeLabel.title = 'There’s no screenshot, so the text is all there is to send.';
    }
    include.addEventListener('change', () => {
      showIncluded();
      void prefs().set(INCLUDE_KEY, include.checked).catch(() => {});
    });
    const foot = el('div', 'foot', input, includeLabel, el('div', 'actions', hint, askBtn));
    const pop = el('div', 'pop', head, body, foot);
    root.append(pop);
    popup = pop;

    // Next to the selection: to its right, else below, else above; kept on screen. For the whole page: top right.
    const w = pop.offsetWidth;
    const h = Math.min(pop.offsetHeight || 360, window.innerHeight - 24);
    let left = whole ? window.innerWidth - w - 16 : box.left + box.width + 12;
    let top = whole ? 16 : box.top;
    if (!whole && left + w > window.innerWidth - 12) {
      left = Math.min(box.left, window.innerWidth - w - 12);
      top = box.top + box.height + 12;
      if (top + Math.max(h, 320) > window.innerHeight - 12) top = box.top - Math.max(h, 320) - 12;
    }
    if (savedPosition) {
      // Where it was last dragged to, kept on screen.
      pop.style.left = `${Math.max(0, Math.min(savedPosition.left, window.innerWidth - w))}px`;
      pop.style.top = `${Math.max(0, Math.min(savedPosition.top, window.innerHeight - Math.min(h, 120)))}px`;
    } else {
      pop.style.left = `${Math.max(12, left)}px`;
      pop.style.top = `${Math.max(12, Math.min(top, window.innerHeight - Math.max(h, 320) - 12))}px`;
    }

    // Drag by the header.
    head.addEventListener('pointerdown', (e) => {
      if ((e.target as HTMLElement).closest('button')) return;
      const r = pop.getBoundingClientRect();
      const dx = e.clientX - r.left;
      const dy = e.clientY - r.top;
      head.setPointerCapture(e.pointerId);
      const move = (m: PointerEvent) => {
        pop.style.left = `${Math.max(0, Math.min(window.innerWidth - 60, m.clientX - dx))}px`;
        pop.style.top = `${Math.max(0, Math.min(window.innerHeight - 40, m.clientY - dy))}px`;
      };
      head.addEventListener('pointermove', move);
      head.addEventListener(
        'pointerup',
        () => {
          head.removeEventListener('pointermove', move);
          const r2 = pop.getBoundingClientRect();
          if (r2.left === r.left && r2.top === r.top) return; // a click, not a move
          savedPosition = { left: Math.round(r2.left), top: Math.round(r2.top) };
          void prefs().set(POSITION_KEY, savedPosition).catch(() => {});
        },
        { once: true },
      );
    });

    close.addEventListener('click', () => {
      if (popup === pop) closePopup();
      else pop.remove();
    });
    reselect.addEventListener('click', () => void select());

    let busy = false;
    const ask = async () => {
      const question = input.value.trim();
      // An empty first question asks for an explanation of the selection (or page) as it is.
      if (busy || (!question && history.length)) return;
      busy = true;
      askBtn.disabled = true;
      await includeReady;
      const everything = include.checked || !image;
      input.value = '';
      const answerEl = el('div', 'a muted thinking', 'Thinking');
      thread.append(el('div', question ? 'q' : 'q muted', question || 'Explain this'), answerEl);
      answerEl.scrollIntoView({ block: 'nearest' });
      if (everything && filesReady && !pageFiles) {
        answerEl.textContent = 'Reading the attached files';
        await filesReady;
        answerEl.textContent = 'Thinking';
      }
      const msg: AskQuestion = {
        type: 'pluset:ask:question',
        question,
        history: [...history],
        image,
        ...(everything
          ? { text: region.text, context: region.context, images: region.images, ...(whole ? { whole: true, files: pageFiles ?? [] } : {}) }
          : { text: '', context: '', images: [], screenshotOnly: true, ...(whole ? { whole: true } : {}) }),
        page: backend.page?.() ?? { title: document.title, url: location.href },
      };
      // Show the answer as it is written, redrawn at most once a frame.
      let latest = '';
      let queued = false;
      let finished = false;
      const draw = () => {
        queued = false;
        if (finished) return;
        answerEl.className = 'a';
        answerEl.replaceChildren(renderAnswer(answerSoFar(latest)));
      };
      const { done, cancel } = backend.ask(msg, (soFar) => {
        latest = soFar;
        if (!queued) {
          queued = true;
          requestAnimationFrame(draw);
        }
      });
      cancelAsk = cancel;
      try {
        const res = await done;
        finished = true;
        answerEl.className = 'a';
        answerEl.replaceChildren(renderAnswer(res.answer));
        history.push({ question, answer: res.answer });
        input.placeholder = 'Ask a follow-up…';
      } catch (e) {
        finished = true;
        answerEl.className = 'a';
        // Keep whatever had arrived, with the error under it.
        answerEl.replaceChildren(...(latest ? [renderAnswer(answerSoFar(latest))] : []), el('div', 'error', errorText(e)));
        input.value = question;
      } finally {
        if (cancelAsk === cancel) cancelAsk = null;
      }
      busy = false;
      askBtn.disabled = false;
      input.focus();
    };
    askBtn.addEventListener('click', () => void ask());
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        void ask();
      }
    });
    if (whole?.typed) {
      input.value = whole.typed;
      input.setSelectionRange(input.value.length, input.value.length);
    }
    input.focus();
    if (whole?.send) void ask();
  }

  backend.onStart?.(() => void select());

  return {
    select: () => void select(),
    showButton(on) {
      buttonOn = on;
      showLaunch();
    },
    putButton(after) {
      if (!after) {
        if (inline) {
          root.append(launch);
          inline.host.remove();
          inline = null;
        }
        return;
      }
      if (!inline) {
        const h = document.createElement('div');
        h.className = `${HOST_CLASS}-button`;
        for (const type of ['click', 'mousedown', 'mouseup', 'pointerdown', 'pointerup']) h.addEventListener(type, (e) => e.stopPropagation());
        const r = h.attachShadow({ mode: 'open' });
        r.append(el('style', '', CSS));
        inline = { host: h, root: r };
      }
      inline.host.style.display = off ? 'none' : 'block';
      if (launch.parentNode !== inline.root) inline.root.append(launch);
      if (after.nextSibling !== inline.host) after.after(inline.host);
    },
    dispose() {
      closePopup();
      off = true;
      host.remove();
      inline?.host.remove();
    },
  };
}
