// Turns files (PDF, PowerPoint, Word, markdown/text, images) or pasted text into
// units. Used by "Add files" on any class, and later by sources that download files
// (HuskyCT slides). Images are kept in the asset store and shown as figures, so the
// viewer, summaries and AI see them like a book's figures.

import { decodeXml, docxXmlToText } from '../ai/studyGuide';
import { putAsset } from '../core/assets';
import { pdfjs, pdfResources } from '../core/pdfjs';
import { isPlaceholderTitle, type Block, type ImageRef, type Section } from '../core/model';
import { readZip } from '../core/zip';
import { markdownImageRefs, markdownTitle, markdownToHtml } from './markdown';
import { pptxToPdf, slideConverter } from './slideRender';

export const FILE_ACCEPT = '.pdf,.pptx,.docx,.md,.markdown,.txt,.text,.tex,.png,.jpg,.jpeg,.gif,.webp,.json';

const IMAGE_TYPES: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };
const escape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export interface FileUnit {
  /** Suggested label (the file name without extension). */
  label: string;
  title: string;
  blocks: Block[];
  /** Asset URLs created for it (to clean up if the unit is replaced). */
  assets: string[];
  /** A PowerPoint file: whether its slides were drawn (else imported as text). */
  drawn?: boolean;
}

/** Builds blocks with sequential IDs. */
class Blocks {
  list: Block[] = [];
  assets: string[] = [];
  private id = 1;
  constructor(readonly space: string) {}

  html(html: string): void {
    if (!html.trim()) return;
    // Pictures inside the text are listed too, so they're cleaned up with the unit.
    const images: ImageRef[] = [...html.matchAll(/<img src="(asset:[^"]*)" alt="([^"]*)"/g)].map((m, k) => ({ id: `inline-${this.id}-${k}`, url: m[1]!, alt: unescape(m[2]!) }));
    this.list.push({ kind: 'text', id: this.id++, caption: '', activityType: null, body: { html, images } });
  }

  async figure(blob: Blob, label: string, caption: string): Promise<void> {
    const url = await putAsset(this.space, blob);
    this.assets.push(url);
    this.figureAt(url, label, caption, await sizeAttrs(blob));
  }

  /**
   * A drawn slide (or page): shown one after another like a PDF reader, with `extra` (its
   * speaker notes and text) right under it. The AI sees the image like a figure.
   */
  async slide(blob: Blob, label: string, caption: string, extra: string, layer: TextLayer | null = null): Promise<void> {
    const url = await putAsset(this.space, blob);
    this.assets.push(url);
    // Where its words are, so they can be selected on the picture (src/app/textLayer.ts).
    let layerAttr = '';
    if (layer?.items.length) {
      const layerUrl = await putAsset(this.space, new Blob([JSON.stringify(layer)], { type: 'application/json' }));
      this.assets.push(layerUrl);
      layerAttr = ` data-text-layer="${escape(layerUrl)}"`;
    }
    const id = `img-${this.id}`;
    const image: ImageRef = { id, url, alt: caption ? `${label}: ${caption}` : label };
    this.list.push({
      kind: 'container',
      id: this.id++,
      caption,
      activityType: null,
      variant: 'Slide',
      label,
      anchor: null,
      body: { html: `<img data-zy-image="${escape(id)}" src="${escape(url)}" alt="${escape(image.alt)}"${await sizeAttrs(blob)}${layerAttr}>${extra}`, images: [image] },
    });
  }

  /** A figure for an image already in the asset store. */
  figureAt(url: string, label: string, caption: string, size = ''): void {
    const id = `img-${this.id}`;
    const image: ImageRef = { id, url, alt: caption || label };
    this.list.push({
      kind: 'container',
      id: this.id++,
      caption,
      activityType: null,
      variant: 'Figure',
      label,
      anchor: null,
      body: { html: `<img data-zy-image="${escape(id)}" src="${escape(url)}" alt="${escape(image.alt)}"${size}>`, images: [image] },
    });
  }
}

/** ` width="…" height="…"` for an image, so the page keeps its space before it loads. */
async function sizeAttrs(blob: Blob): Promise<string> {
  const bmp = await createImageBitmap(blob).catch(() => null);
  if (!bmp) return '';
  const attrs = ` width="${bmp.width}" height="${bmp.height}"`;
  bmp.close();
  return attrs;
}

const unescape = (s: string) => s.replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const baseName = (name: string) => name.replace(/\.[^.]+$/, '').replace(/[_]+/g, ' ').trim();

export async function fileToUnit(file: File, space: string, onProgress: (m: string) => void = () => {}): Promise<FileUnit> {
  const ext = (file.name.split('.').pop() ?? '').toLowerCase();
  const label = baseName(file.name);
  const b = new Blocks(space);
  let title = label;
  let drawn: boolean | undefined;

  if (ext === 'pdf') await pdfBlocks(file, b, onProgress);
  else if (ext === 'pptx') {
    const deck = await pptxBlocks(file, b, onProgress);
    title = deck.title ?? label;
    drawn = deck.drawn;
  }
  else if (ext === 'docx') {
    const xml = await readZip(await file.arrayBuffer())?.text('word/document.xml');
    if (!xml) throw new Error(`${file.name} isn't a readable Word document.`);
    b.html(docxXmlToText(xml).split(/\n+/).map((p) => `<p>${escape(p)}</p>`).join('\n'));
  } else if (ext in IMAGE_TYPES) {
    await b.figure(new Blob([await file.arrayBuffer()], { type: IMAGE_TYPES[ext] }), label, '');
  } else if (['md', 'markdown', 'txt', 'text', 'tex'].includes(ext) || file.type.startsWith('text/')) {
    const text = await file.text();
    title = markdownTitle(text) ?? label;
    if (ext === 'tex') b.html(`<pre>${escape(text)}</pre>`);
    else await markdownBlocks(text, b);
  } else {
    throw new Error(`Pluset can't read .${ext} files yet. Use PDF, PowerPoint (.pptx), Word (.docx), markdown, text or images.`);
  }
  if (!b.list.length) throw new Error(`No content could be read from ${file.name}.`);
  return { label, title, blocks: b.list, assets: b.assets, ...(drawn === undefined ? {} : { drawn }) };
}

/** Pasted text (markdown welcome) as a unit. */
export function textToUnit(text: string, label: string): FileUnit {
  const b = new Blocks('');
  b.html(markdownToHtml(text));
  return { label, title: markdownTitle(text) ?? label, blocks: b.list, assets: [] };
}

/** Finds the image file a note refers to (a relative path, or an Obsidian file name), or null. */
export type ImageResolver = (src: string) => Promise<Blob | null>;

/** A markdown note as a unit, with the pictures it refers to. */
export async function markdownToUnit(md: string, label: string, space: string, resolveImage?: ImageResolver): Promise<FileUnit> {
  const b = new Blocks(space);
  await markdownBlocks(md, b, resolveImage);
  if (!b.list.length) b.html('<p><i>(This note is empty.)</i></p>');
  return { label, title: markdownTitle(md) ?? label, blocks: b.list, assets: b.assets };
}

async function markdownBlocks(md: string, b: Blocks, resolveImage?: ImageResolver): Promise<void> {
  const urls = new Map<string, string>();
  const names = new Map<string, string>();
  if (resolveImage) {
    for (const src of markdownImageRefs(md)) {
      if (/^(https?|data|file):/i.test(src)) continue;
      const blob = await resolveImage(src).catch(() => null);
      if (!blob) continue;
      const url = await putAsset(b.space, blob);
      b.assets.push(url);
      urls.set(src, url);
      names.set(url, baseName(src.split(/[\\/]/).pop() ?? src));
    }
  }
  const html = markdownToHtml(md, { image: (src) => urls.get(src) ?? (/^https?:/i.test(src) ? src : null) });
  // A picture on a line of its own becomes a figure, shown and sent to the AI like a book's figures.
  let n = 0;
  html.split(/<p>(<img src="asset:[^"]*" alt="[^"]*">)<\/p>/).forEach((part, i) => {
    if (i % 2 === 0) return b.html(part);
    const [, url, alt] = /src="([^"]*)" alt="([^"]*)"/.exec(part)!;
    b.figureAt(url!, String(++n), unescape(alt!) || names.get(url!) || '');
  });
}

/* ---------- PDF: each page's text, plus an image of the page ---------- */

type PdfDoc = import('pdfjs-dist').PDFDocumentProxy;

/** Opens a PDF for `fn`, and closes it after. */
async function withPdf<T>(data: ArrayBuffer, fn: (doc: PdfDoc) => Promise<T>): Promise<T> {
  const task = (await pdfjs()).getDocument({ data: new Uint8Array(data), ...pdfResources() });
  try {
    return await fn(await task.promise);
  } finally {
    await task.destroy();
  }
}

/**
 * Where a page's words are, for selecting them on its picture: each run of text as
 * [text, left, top, font size, width, angle in radians, ends a line], all lengths as a
 * fraction of the page's width.
 */
export interface TextLayer {
  items: [string, number, number, number, number, number, boolean][];
}

type PdfPage = import('pdfjs-dist').PDFPageProxy;
type TextContent = Awaited<ReturnType<PdfPage['getTextContent']>>;

export function textLayer(content: TextContent, viewport: { width: number; transform: number[] }): TextLayer {
  const [va, vb, vc, vd, ve, vf] = viewport.transform as [number, number, number, number, number, number];
  const W = viewport.width;
  const round = (x: number) => Math.round(x * 1e5) / 1e5;
  const items: TextLayer['items'] = [];
  for (const item of content.items) {
    if (!('str' in item)) continue;
    if (!item.str.trim()) {
      if (item.hasEOL && items.length) items[items.length - 1]![6] = true;
      continue;
    }
    // The item's transform, in page pixels (pdf.js's Util.transform(viewport.transform, item.transform)).
    const [a, b, c, d, e, f] = item.transform as [number, number, number, number, number, number];
    const tx = [va * a + vc * b, vb * a + vd * b, va * c + vc * d, vb * c + vd * d, va * e + vc * f + ve, vb * e + vd * f + vf];
    const size = Math.hypot(tx[2]!, tx[3]!);
    if (!size) continue;
    const angle = Math.atan2(tx[1]!, tx[0]!);
    const ascent = content.styles[item.fontName]?.ascent || 0.8;
    // The top-left corner: up from the baseline by the font's ascent, turned with the text.
    const left = tx[4]! + size * ascent * Math.sin(angle);
    const top = tx[5]! - size * ascent * Math.cos(angle);
    const width = item.width * (Math.hypot(va, vb) || 1);
    items.push([item.str, round(left / W), round(top / W), round(size / W), round(width / W), round(angle), !!item.hasEOL]);
  }
  return { items };
}

/** Page `n` as an image (keeps the diagrams, plots and equations its text loses), its lines of text, and where they are. */
async function pdfPage(doc: PdfDoc, n: number): Promise<{ image: Blob | null; lines: string[]; layer: TextLayer }> {
  const page = await doc.getPage(n);
  const content = await page.getTextContent();
  const lines: string[] = [];
  let line = '';
  for (const item of content.items) {
    if (!('str' in item)) continue;
    line += item.str;
    if (item.hasEOL) {
      lines.push(line.trim());
      line = '';
    }
  }
  if (line.trim()) lines.push(line.trim());
  const base = page.getViewport({ scale: 1 });
  const viewport = page.getViewport({ scale: Math.min(2, 1400 / base.width) });
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(viewport.width);
  canvas.height = Math.round(viewport.height);
  // 'print' draws without waiting for animation frames, which Chrome stops in background tabs
  // (with the default, a sync stalls while you're on another tab).
  await page.render({ canvas, canvasContext: canvas.getContext('2d')!, viewport, intent: 'print' }).promise;
  const image = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', 0.85));
  // Its pixels let go now, not whenever the garbage collector gets to it: a long PDF's pages
  // would otherwise pile up (several MB each) and run the app out of memory.
  canvas.width = canvas.height = 0;
  const layer = textLayer(content, base);
  page.cleanup();
  return { image, lines: lines.filter(Boolean), layer };
}

async function pdfBlocks(file: File, b: Blocks, onProgress: (m: string) => void): Promise<void> {
  await withPdf(await file.arrayBuffer(), async (doc) => {
    for (let n = 1; n <= doc.numPages; n++) {
      onProgress(`${file.name}: page ${n} of ${doc.numPages}`);
      const { image, lines, layer } = await pdfPage(doc, n);
      const heading = lines[0] && lines[0].length < 90 ? lines[0] : '';
      const text = lines.map((l) => `<p>${escape(l)}</p>`).join('\n');
      // Pages one after another like a PDF reader, their text selectable on the page and
      // also folded away under it (for search and the AI); without a picture, just the text.
      if (image) await b.slide(image, `Page ${n}`, heading, text ? `<details class="slide-text"><summary>Page text</summary>${text}</details>` : '', layer);
      else {
        b.html(`<h3>Page ${n}${heading ? `: ${escape(heading)}` : ''}</h3>`);
        b.html(text);
      }
    }
  });
}

/**
 * Versioning for a synced PDF whose file fingerprint is `base`: also says how its pages are
 * shown, so PDFs are redone once when that gets better: pages3, scanned pages (JBIG2, JPEG 2000)
 * and fonts a PDF doesn't embed, once drawn blank or missing their writing.
 */
export const pdfVersion = (base: string, sep = '|') => `${base}${sep}pages3`;

/* ---------- PowerPoint: slide text, speaker notes and pictures, in slide order ---------- */

const rels = (xml: string | null) =>
  new Map([...(xml ?? '').matchAll(/<Relationship\b[^>]*\bId="([^"]+)"[^>]*\bTarget="([^"]+)"/g)].map((m) => [m[1]!, m[2]!]));

const resolvePath = (from: string, target: string) => {
  const parts = from.split('/').slice(0, -1);
  for (const seg of target.split('/')) {
    if (seg === '..') parts.pop();
    else if (seg !== '.') parts.push(seg);
  }
  return parts.join('/');
};

/** Paragraphs of a slide or notes XML, as text. */
export function pptxParagraphs(xml: string): string[] {
  return [...xml.matchAll(/<a:p>([\s\S]*?)<\/a:p>/g)]
    .map((p) => [...p[1]!.matchAll(/<a:t>([\s\S]*?)<\/a:t>|<a:br\/>/g)].map((t) => (t[0] === '<a:br/>' ? '\n' : decodeXml(t[1] ?? ''))).join(''))
    .map((t) => t.trim())
    .filter(Boolean);
}

/**
 * A PowerPoint file. With the helper's LibreOffice, each slide is shown as an image of the
 * slide itself, with its text tucked under it (still read by search and the AI); otherwise
 * as its text and the pictures on it.
 */
async function pptxBlocks(file: File, b: Blocks, onProgress: (m: string) => void): Promise<{ title: string | null; drawn: boolean }> {
  const converter = await slideConverter();
  let pdf: ArrayBuffer | null = null;
  if (converter) {
    onProgress(`${file.name}: drawing the slides with LibreOffice…`);
    pdf = await pptxToPdf(converter, file).catch((e) => {
      onProgress(`${file.name}: couldn’t draw the slides (${e instanceof Error ? e.message : String(e)}); importing their text instead.`);
      return null;
    });
  }
  const title = pdf ? await withPdf(pdf, (doc) => pptxContent(file, b, onProgress, doc)) : await pptxContent(file, b, onProgress, null);
  return { title, drawn: b.list.some((x) => x.kind === 'container' && x.variant === 'Slide') };
}

async function pptxContent(file: File, b: Blocks, onProgress: (m: string) => void, doc: PdfDoc | null): Promise<string | null> {
  const zip = readZip(await file.arrayBuffer());
  if (!zip) throw new Error(`${file.name} isn't a readable PowerPoint file.`);
  const presRels = rels(await zip.text('ppt/_rels/presentation.xml.rels'));
  const pres = (await zip.text('ppt/presentation.xml')) ?? '';
  let slides = [...pres.matchAll(/<p:sldId\b[^>]*r:id="([^"]+)"/g)].map((m) => presRels.get(m[1]!)).filter((t): t is string => !!t).map((t) => resolvePath('ppt/presentation.xml', t));
  if (!slides.length) {
    slides = zip.names.filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n)).sort((a, c) => Number(/\d+/.exec(a.slice(16))) - Number(/\d+/.exec(c.slice(16))));
  }
  const core = await zip.text('docProps/core.xml');
  const docTitle = core ? decodeXml(/<dc:title>([\s\S]*?)<\/dc:title>/.exec(core)?.[1] ?? '').trim() : '';

  // LibreOffice leaves hidden slides out of the PDF; match pages to the shown slides.
  const xmls = await Promise.all(slides.map(async (path) => (await zip.text(path)) ?? ''));
  const hidden = xmls.map((xml) => /<p:sld\b[^>]*\sshow="(0|false)"/.test(xml));
  const shown = doc && doc.numPages === hidden.filter((h) => !h).length;
  let page = 0;

  for (const [i, path] of slides.entries()) {
    onProgress(`${file.name}: slide ${i + 1} of ${slides.length}`);
    const xml = xmls[i]!;
    if (shown && hidden[i]) continue;
    page++;
    const paras = pptxParagraphs(xml);
    const slideRels = rels(await zip.text(path.replace(/slides\/(slide\d+\.xml)$/, 'slides/_rels/$1.rels')));
    const heading = paras[0] && paras[0].length < 100 ? paras[0] : '';
    const rest = paras.slice(heading ? 1 : 0).map((p) => `<p>${escape(p).replace(/\n/g, '<br>')}</p>`).join('\n');

    // Speaker notes often carry the explanation the slide only hints at.
    const notesTarget = [...slideRels.values()].find((t) => /notesSlide/.test(t));
    const notes = notesTarget ? await zip.text(resolvePath(path, notesTarget)) : null;
    const noteParas = notes ? pptxParagraphs(notes).filter((p) => !/^\d+$/.test(p)) : [];
    const notesHtml = noteParas.length ? noteParas.map(escape).join('<br>') : '';

    const rendered = doc && page <= doc.numPages ? await pdfPage(doc, page) : null;
    const drawn = rendered?.image;
    if (drawn) {
      // The slide as it looks, its notes under it, and its text (for search and the AI) folded away.
      const text = paras.length ? `<details class="slide-text"><summary>Slide text</summary>${paras.map((p) => `<p>${escape(p).replace(/\n/g, '<br>')}</p>`).join('')}</details>` : '';
      await b.slide(drawn, `Slide ${i + 1}`, heading, (notesHtml ? `<div class="slide-notes"><b>Notes:</b> ${notesHtml}</div>` : '') + text, rendered.layer);
      continue;
    }

    b.html(`<h3>Slide ${i + 1}${heading ? `: ${escape(heading)}` : ''}</h3>`);
    b.html(rest);
    // Pictures on the slide, in the order they're placed.
    const seen = new Set<string>();
    for (const m of xml.matchAll(/<a:blip\b[^>]*r:embed="([^"]+)"/g)) {
      const target = slideRels.get(m[1]!);
      if (!target) continue;
      const media = resolvePath(path, target);
      const ext = (media.split('.').pop() ?? '').toLowerCase();
      if (seen.has(media) || !IMAGE_TYPES[ext]) continue; // vector formats (emf/wmf/svg) can't be shown or sent
      seen.add(media);
      const bytes = await zip.bytes(media);
      if (bytes && bytes.length > 2000) await b.figure(new Blob([bytes], { type: IMAGE_TYPES[ext] }), `Slide ${i + 1}`, heading);
    }
    if (notesHtml) b.html(`<blockquote><p><b>Speaker notes:</b> ${notesHtml}</p></blockquote>`);
  }
  return docTitle && !isPlaceholderTitle(docTitle) ? docTitle : null;
}
