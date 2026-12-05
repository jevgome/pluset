// Makes the words on a drawn slide selectable, like a PDF reader: invisible text laid over the
// picture where each word is drawn (positions recorded at import, src/sources/fileUnits.ts).

import { getAsset } from '../core/assets';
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

function load(url: string): Promise<TextLayer | null> {
  let p = loaded.get(url);
  if (!p) {
    p = getAsset(url)
      .then(async (blob) => (blob ? (JSON.parse(await blob.text()) as TextLayer) : null))
      .catch(() => null);
    loaded.set(url, p);
  }
  return p;
}

function layerEl(layer: TextLayer): HTMLElement {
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
    if (eol) el.append(document.createElement('br'));
  }
  return el;
}

/** Lays selectable text over each slide picture in `root` that has its word positions. */
export function addTextLayers(root: HTMLElement): void {
  for (const img of root.querySelectorAll<HTMLImageElement>('img[data-text-layer]')) {
    const url = img.dataset.textLayer!;
    const page = document.createElement('div');
    page.className = 'slide-page';
    img.replaceWith(page);
    page.append(img);
    void load(url).then((layer) => {
      if (layer?.items.length) page.append(layerEl(layer));
    });
  }
}
