// Drawn slides and PDF pages in the viewer. Their words are selectable like a PDF reader: invisible
// text laid over the picture where each word is drawn (positions recorded at import,
// src/sources/fileUnits.ts). Speaker notes open from an icon beside the slide.

import { getAsset } from '../core/assets';
import { whenNear } from '../core/nearby';
import type { TextLayer } from '../sources/fileUnits';

const FONT = 'sans-serif';
let measurer: CanvasRenderingContext2D | null = null;

/** How wide `text` is in the layer's font, in font sizes. */
function measure(text: string): number {
  measurer ??= document.createElement('canvas').getContext('2d');
  if (!measurer) return 0;
  measurer.font = `100px ${FONT}`;
  return measurer.measureText(text).width / 100;
}

const loaded = new Map<string, Promise<TextLayer | null>>();

/** The pages' words, the last few dozen kept (a textbook has hundreds of pages). */
function load(url: string): Promise<TextLayer | null> {
  let p = loaded.get(url);
  if (p) loaded.delete(url); // to the end: used last
  else {
    p = getAsset(url)
      .then(async (blob) => (blob ? (JSON.parse(await blob.text()) as TextLayer) : null))
      .catch(() => null);
  }
  loaded.set(url, p);
  while (loaded.size > 40) loaded.delete(loaded.keys().next().value!);
  return p;
}

export function layerEl(layer: TextLayer): HTMLElement {
  const el = document.createElement('div');
  el.className = 'text-layer';
  for (const [text, left, top, size, width, angle, eol] of layer.items) {
    const span = document.createElement('span');
    span.textContent = text;
    span.style.left = `${left * 100}cqw`;
    span.style.top = `${top * 100}cqw`;
    span.style.fontSize = `${size * 100}cqw`;
    // Stretched to the width the word has on the slide, since the slide's own font isn't used here.
    const natural = measure(text);
    const scale = natural > 0 && width > 0 ? width / size / natural : 1;
    const turns = [angle ? `rotate(${angle}rad)` : '', Math.abs(scale - 1) > 0.01 ? `scaleX(${scale.toFixed(4)})` : ''].filter(Boolean);
    if (turns.length) span.style.transform = turns.join(' ');
    el.append(span);
    // Line ends, so copied text keeps its lines (placed out of the way, never shown).
    if (eol) el.append(document.createElement('br'));
  }
  const end = document.createElement('div');
  end.className = 'text-layer__end';
  el.append(end);
  watchSelection(el, end);
  return el;
}

/*
 * Selecting across invisible text, as pdf.js does it (web/text_layer_builder.js). Over empty
 * parts of the slide Chrome would pick whichever text comes nearest in the page's order, so the
 * highlight jumped far from the pointer. While selecting, an unselectable cover sits over the
 * empty parts; and in Chrome before 148, it moves next to the moving end of the selection.
 */
const layers = new Map<HTMLElement, HTMLElement>();
let listening = false;

function watchSelection(layer: HTMLElement, end: HTMLElement): void {
  layers.set(layer, end);
  layer.addEventListener('mousedown', () => layer.classList.add('selecting'));
  if (listening) return;
  listening = true;

  const reset = (end: HTMLElement, layer: HTMLElement) => {
    if (!layer.isConnected) return void layers.delete(layer);
    layer.append(end);
    end.style.userSelect = '';
    layer.classList.remove('selecting');
  };
  const resetAll = () => layers.forEach(reset);
  let pointerDown = false;
  document.addEventListener('pointerdown', () => (pointerDown = true));
  document.addEventListener('pointerup', () => {
    pointerDown = false;
    resetAll();
  });
  window.addEventListener('blur', () => {
    pointerDown = false;
    resetAll();
  });
  document.addEventListener('keyup', () => !pointerDown && resetAll());

  const chrome = /\bChrome\/(\d+)\b/.exec(navigator.userAgent)?.[1];
  const moveCover = !!chrome && Number(chrome) < 148;
  let prev: Range | null = null;
  document.addEventListener('selectionchange', () => {
    const selection = document.getSelection();
    if (!selection?.rangeCount) return resetAll();
    const active = new Set<HTMLElement>();
    for (let i = 0; i < selection.rangeCount; i++) {
      const range = selection.getRangeAt(i);
      if (range.collapsed && !pointerDown) continue;
      for (const layer of layers.keys()) if (range.intersectsNode(layer)) active.add(layer);
    }
    for (const [layer, end] of layers) {
      if (active.has(layer)) layer.classList.add('selecting');
      else reset(end, layer);
    }
    if (!moveCover) return;
    const range = selection.getRangeAt(0);
    const movingStart = !!prev && (range.compareBoundaryPoints(Range.END_TO_END, prev) === 0 || range.compareBoundaryPoints(Range.START_TO_END, prev) === 0);
    let anchor: Node | null = movingStart ? range.startContainer : range.endContainer;
    if (anchor.nodeType === Node.TEXT_NODE) anchor = anchor.parentNode;
    if (!movingStart && range.endOffset === 0 && anchor) {
      do {
        while (anchor && !anchor.previousSibling) anchor = anchor.parentNode;
        anchor = anchor?.previousSibling ?? null;
      } while (anchor && !anchor.childNodes.length);
    }
    const layer = anchor?.parentElement?.closest<HTMLElement>('.text-layer');
    const end = layer && layers.get(layer);
    if (anchor && end) {
      end.style.userSelect = 'text';
      anchor.parentElement!.insertBefore(end, movingStart ? anchor : anchor.nextSibling);
    }
    prev = range.cloneRange();
  });
}

const BUBBLE =
  '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M5 3h14a3 3 0 0 1 3 3v9a3 3 0 0 1-3 3h-7.6l-4.7 3.6A1 1 0 0 1 5 20.8V18a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3Zm2 5.5a1 1 0 0 0 0 2h10a1 1 0 1 0 0-2H7Zm0 4a1 1 0 1 0 0 2h6a1 1 0 1 0 0-2H7Z"/></svg>';

/**
 * Lays out a drawn slide (or PDF page) in `body`: its words selectable on the picture, and its
 * speaker notes behind a speech-bubble icon to the right, which opens leftward over the slide on
 * hover. `notesColumn` keeps that column even without notes, so a deck's slides line up.
 */
export function setUpSlide(body: HTMLElement, notesColumn: boolean): void {
  const img = body.querySelector<HTMLImageElement>(':scope > img');
  if (!img) return;
  const page = document.createElement('div');
  page.className = 'slide-page';
  img.replaceWith(page);
  page.append(img);
  const url = img.dataset.textLayer;
  if (url) {
    // Laid over the page only while it's near the reading position: a page's words are
    // hundreds of elements, too many to keep for every page of a long PDF.
    let wanted = false;
    whenNear(
      page,
      () => {
        if (wanted) return;
        wanted = true;
        void load(url).then((layer) => {
          if (wanted && layer?.items.length && !page.querySelector(':scope > .text-layer')) page.append(layerEl(layer));
        });
      },
      () => {
        wanted = false;
        page.querySelector(':scope > .text-layer')?.remove();
      },
    );
  }

  const notes = body.querySelector<HTMLElement>(':scope > .slide-notes');
  if (!notes && !notesColumn) return;
  const row = document.createElement('div');
  row.className = 'slide-row';
  page.replaceWith(row);
  const col = document.createElement('div');
  col.className = 'slide-notes-col';
  row.append(page, col);
  if (!notes) return;
  notes.remove();
  notes.querySelector(':scope > b:first-child')?.remove(); // the "Notes:" label
  const tip = document.createElement('div');
  tip.className = 'slide-notes-tip';
  tip.tabIndex = 0;
  tip.setAttribute('aria-label', 'Speaker notes');
  const icon = document.createElement('span');
  icon.className = 'slide-notes-icon';
  icon.innerHTML = BUBBLE;
  const text = document.createElement('div');
  text.className = 'slide-notes-text';
  text.append(...notes.childNodes);
  tip.append(icon, text);
  col.append(tip);
}
