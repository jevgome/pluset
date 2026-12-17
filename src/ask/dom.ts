// Page-side helpers shared by the zyBooks content script and the app: reading
// formulas back out of a rendered page, and rendering AI text with math. No app
// imports here, so the content script bundle stays small.

import katex from 'katex';

export const MATH_CONTAINERS = 'mjx-container, .MathJax, .MathJax_Display, .MathJax_SVG, .MathJax_CHTML, .katex, math';

/** One readable form of a rendered formula: its TeX source if the page kept it, else its MathML leaves. */
export function mathSource(el: Element): string {
  const tex =
    el.querySelector('annotation[encoding*="tex" i]')?.textContent ??
    (el.nextElementSibling?.matches('script[type^="math/tex"]') ? el.nextElementSibling.textContent : null);
  if (tex) return tex;
  const math = el.matches('math') ? el : el.querySelector('math');
  if (math) {
    const leaves = [...math.querySelectorAll('mi, mn, mo, mtext, ms')].map((l) => l.textContent ?? '');
    if (leaves.length) return leaves.join(' ');
  }
  return el.getAttribute('aria-label') ?? el.textContent ?? '';
}

/** Text with \( \) and \[ \] math, rendered as native MathML (no fonts or stylesheet needed). */
export function mathText(text: string): DocumentFragment {
  const frag = document.createDocumentFragment();
  const re = /\\\(([\s\S]+?)\\\)|\\\[([\s\S]+?)\\\]|\$\$([\s\S]+?)\$\$/g;
  let last = 0;
  for (const m of text.matchAll(re)) {
    if (m.index! > last) frag.append(text.slice(last, m.index));
    const display = m[1] === undefined;
    const span = document.createElement('span');
    span.className = display ? 'math math--display' : 'math';
    span.innerHTML = katex.renderToString((m[1] ?? m[2] ?? m[3])!, { output: 'mathml', throwOnError: false, displayMode: display });
    frag.append(span);
    last = m.index! + m[0].length;
  }
  frag.append(text.slice(last));
  return frag;
}


/* ---------- Reading a selected region ---------- */

export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

const intersects = (r: DOMRect | DOMRectReadOnly, b: Box) =>
  r.width > 0 && r.height > 0 && r.right > b.left && r.left < b.left + b.width && r.bottom > b.top && r.top < b.top + b.height;

const BLOCK_TAGS = new Set(['P', 'DIV', 'LI', 'TR', 'TABLE', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'SECTION', 'ARTICLE', 'FIGURE', 'FIGCAPTION', 'BLOCKQUOTE', 'PRE', 'UL', 'OL', 'DT', 'DD']);
const SKIP = 'script, style, noscript, template, .MathJax_Preview, mjx-assistive-mml, .MJX_Assistive_MathML, .katex-mathml';

/**
 * The text (with formulas as \( TeX \)) of everything inside `box` (viewport
 * coordinates), in reading order, plus the nearest container's text for context.
 * Elements matching `ignore` (Pluset's own UI) are skipped.
 */
export function readRegion(box: Box, ignore: string): { text: string; context: string; images: string[] } {
  const out: string[] = [];
  const hits: Node[] = [];
  const images: string[] = [];
  const range = document.createRange();

  const walk = (n: Node) => {
    if (n.nodeType === Node.TEXT_NODE) {
      if (!(n.textContent ?? '').trim()) return;
      range.selectNodeContents(n);
      if ([...range.getClientRects()].some((r) => intersects(r, box))) {
        out.push(n.textContent ?? '');
        hits.push(n);
      }
      return;
    }
    if (!(n instanceof Element) || n.matches(ignore) || n.matches(SKIP)) return;
    const rect = n.getBoundingClientRect();
    if (n.matches(MATH_CONTAINERS)) {
      if (intersects(rect, box)) {
        const display = rect.width > 0 && /display/i.test(`${n.className} ${n.getAttribute('display') ?? ''}`);
        out.push(display ? `\n\\[${mathSource(n)}\\]\n` : ` \\(${mathSource(n)}\\) `);
        hits.push(n);
      }
      return;
    }
    if (n instanceof HTMLImageElement) {
      if (intersects(rect, box) && n.currentSrc && images.length < 4) images.push(n.currentSrc);
      if (intersects(rect, box) && n.alt) out.push(` [image: ${n.alt}] `);
      return;
    }
    // Skip laid-out subtrees entirely outside the box (fixed/absolute children may escape, so only when not overflowing).
    if (rect.width > 0 && rect.height > 0 && !intersects(rect, box) && getComputedStyle(n).overflow !== 'visible') return;
    if (n.matches('input, select, textarea')) {
      if (intersects(rect, box)) out.push(` [${n.getAttribute('aria-label') ?? 'input'}: ${(n as HTMLInputElement).value ?? ''}] `);
      return;
    }
    const block = BLOCK_TAGS.has(n.tagName);
    if (block) out.push('\n');
    if (n.tagName === 'BR') out.push('\n');
    for (const c of n.childNodes) walk(c);
    if (n.tagName === 'TD' || n.tagName === 'TH') out.push(' | ');
    if (block) out.push('\n');
  };
  walk(document.body);
  const text = tidy(out.join(''));

  // Context: the smallest container around the selection with a good amount of text.
  let context = '';
  if (hits.length) {
    let root: Element | null = hits[0] instanceof Element ? hits[0] : hits[0]!.parentElement;
    while (root && root !== document.body && !hits.every((h) => root!.contains(h))) root = root.parentElement;
    while (root && root !== document.body && (root.textContent ?? '').length < 3000) root = root.parentElement;
    if (root) context = tidy(textOf(root, ignore));
    const at = context.indexOf(text.slice(0, 40));
    if (context.length > 12_000) context = context.slice(Math.max(0, (at < 0 ? 0 : at) - 6000)).slice(0, 12_000);
  }
  return { text, context, images };
}

function textOf(root: Element, ignore: string): string {
  const out: string[] = [];
  const walk = (n: Node) => {
    if (n.nodeType === Node.TEXT_NODE) return void out.push(n.textContent ?? '');
    if (!(n instanceof Element) || n.matches(ignore) || n.matches(SKIP)) return;
    if (n.matches(MATH_CONTAINERS)) return void out.push(` \\(${mathSource(n)}\\) `);
    const block = BLOCK_TAGS.has(n.tagName);
    if (block) out.push('\n');
    for (const c of n.childNodes) walk(c);
    if (block) out.push('\n');
  };
  walk(root);
  return out.join('');
}

/** The documents of the page: this one and the frames it shows from its own site (HuskyCT's older pages use frames). */
function documents(): Document[] {
  const docs: Document[] = [document];
  for (let i = 0; i < docs.length && docs.length < 12; i++) {
    for (const f of docs[i]!.querySelectorAll('iframe, frame')) {
      try {
        const d = (f as HTMLIFrameElement).contentDocument;
        if (d?.body) docs.push(d);
      } catch {
        /* another site's frame */
      }
    }
  }
  return docs;
}

/** All the page's text (for asking about the whole page), up to `max` characters. */
export function pageText(ignore: string, max = 60_000): string {
  return tidy(documents().map((d) => textOf(d.body, ignore)).join('\n\n')).slice(0, max);
}

/** Files linked from the page: HuskyCT file links and links to documents, at most `max`. */
export function fileLinks(max = 12): { name: string; url: string }[] {
  const out: { name: string; url: string }[] = [];
  const seen = new Set<string>();
  for (const d of documents()) {
    for (const a of d.querySelectorAll<HTMLAnchorElement>('a[href]')) {
      let url: URL;
      try {
        url = new URL(a.href, d.baseURI);
      } catch {
        continue;
      }
      if (!/^https?:$/.test(url.protocol)) continue;
      const file = /\/bbcswebdav\//.test(url.pathname) || /\/attachments\/[^/]+\/download/.test(url.pathname) || /\.(pdf|pptx|docx|txt|md)$/i.test(url.pathname);
      const key = url.origin + url.pathname;
      if (!file || seen.has(key)) continue;
      seen.add(key);
      let name = '';
      try {
        name = (JSON.parse(a.getAttribute('data-bbfile') ?? '{}') as { linkName?: string }).linkName ?? '';
      } catch {
        /* no file details */
      }
      name ||= (a.textContent ?? '').trim() || decodeURIComponent(url.pathname.split('/').pop() ?? '');
      out.push({ name: name.slice(0, 120), url: url.href });
      if (out.length >= max) return out;
    }
  }
  return out;
}

const tidy = (s: string) =>
  s
    .replace(/[ \t ]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

/* ---------- Rendering AI answers ---------- */

const ANSWER_TAGS = new Set(['P', 'BR', 'B', 'STRONG', 'I', 'EM', 'UL', 'OL', 'LI', 'SUB', 'SUP', 'CODE']);

/** A figure in an answer, `<scene>{json}</scene>`; `<scene pending>` while it's still being written. */
const SCENE_BLOCK = /<scene( pending)?>([\s\S]*?)<\/scene>/gi;

/**
 * A partly written answer, ready to show: without a code fence the model may have opened it
 * with, without a formula or tag that hasn't been closed yet (it would show as raw text), and
 * with a figure still being written replaced by `<scene pending></scene>`.
 */
export function answerSoFar(text: string): string {
  let t = text.replace(/^\s*```[a-z]*\n?/i, '').replace(/\n?```\s*$/, '');
  const lower = t.toLowerCase();
  const closeAt = lower.lastIndexOf('</scene>');
  const done = closeAt < 0 ? 0 : closeAt + '</scene>'.length;
  const open = lower.indexOf('<scene', done);
  const pending = open >= 0;
  if (pending) t = t.slice(0, open);
  let tail = t.slice(done);
  const re = /\\\(([\s\S]+?)\\\)|\\\[([\s\S]+?)\\\]|\$\$([\s\S]+?)\$\$/g;
  let end = 0;
  for (const m of tail.matchAll(re)) end = m.index! + m[0].length;
  const unclosed = tail.slice(end).search(/\\\(|\\\[|\$\$/);
  if (unclosed >= 0) tail = tail.slice(0, end + unclosed);
  tail = tail.replace(/<[^>]*$/, '');
  return t.slice(0, done) + tail + (pending ? '<scene pending></scene>' : '');
}

/** Draws an answer's figure from its JSON (null: still being written). */
export type FigureRenderer = (source: string | null) => Node;

/**
 * AI answer text (a few HTML tags, math in \( \) / \[ \]) as safe DOM: other tags are flattened,
 * all attributes dropped. Figures are drawn by `figure` (left out without one).
 */
export function renderAnswer(text: string, figure?: FigureRenderer): DocumentFragment {
  const frag = document.createDocumentFragment();
  // Figures are cut out before the HTML is read: their JSON may hold "<".
  let last = 0;
  for (const m of text.matchAll(SCENE_BLOCK)) {
    frag.append(renderHtml(text.slice(last, m.index)));
    if (figure) frag.append(figure(m[1] ? null : m[2]!));
    last = m.index! + m[0].length;
  }
  frag.append(renderHtml(text.slice(last)));
  return frag;
}

function renderHtml(text: string): DocumentFragment {
  const frag = document.createDocumentFragment();
  if (!text.trim()) return frag;
  const html = /<\/?[a-z][\s\S]*>/i.test(text) ? text : text.split(/\n{2,}/).map((p) => `<p>${p.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/\n/g, '<br>')}</p>`).join('');
  const parsed = new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html').body;
  const copy = (from: Node, to: Node) => {
    for (const c of from.childNodes) {
      if (c.nodeType === Node.TEXT_NODE) to.appendChild(mathText(c.textContent ?? ''));
      else if (c instanceof Element) {
        if (ANSWER_TAGS.has(c.tagName)) {
          const el = document.createElement(c.tagName.toLowerCase());
          copy(c, el);
          to.appendChild(el);
        } else if (!/^(SCRIPT|STYLE|IFRAME|OBJECT|EMBED)$/.test(c.tagName)) copy(c, to);
      }
    }
  };
  copy(parsed, frag);
  return frag;
}
