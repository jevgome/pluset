// Turns files (PDF, PowerPoint, Word, markdown/text, images) or pasted text into
// units. Used by "Add files" on any class, and later by sources that download files
// (HuskyCT slides). Images are kept in the asset store and shown as figures, so the
// viewer, summaries and AI see them like a book's figures.

import { decodeXml, docxXmlToText } from '../ai/studyGuide';
import { putAsset } from '../core/assets';
import type { Block, ImageRef, Section } from '../core/model';
import { readZip } from '../core/zip';
import { markdownImageRefs, markdownTitle, markdownToHtml } from './markdown';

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
    this.figureAt(url, label, caption);
  }

  /** A figure for an image already in the asset store. */
  figureAt(url: string, label: string, caption: string): void {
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
      body: { html: `<img data-zy-image="${escape(id)}" src="${escape(url)}" alt="${escape(image.alt)}">`, images: [image] },
    });
  }
}

const unescape = (s: string) => s.replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const baseName = (name: string) => name.replace(/\.[^.]+$/, '').replace(/[_]+/g, ' ').trim();

export async function fileToUnit(file: File, space: string, onProgress: (m: string) => void = () => {}): Promise<FileUnit> {
  const ext = (file.name.split('.').pop() ?? '').toLowerCase();
  const label = baseName(file.name);
  const b = new Blocks(space);
  let title = label;

  if (ext === 'pdf') await pdfBlocks(file, b, onProgress);
  else if (ext === 'pptx') title = (await pptxBlocks(file, b, onProgress)) ?? label;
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
  return { label, title, blocks: b.list, assets: b.assets };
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

async function pdfBlocks(file: File, b: Blocks, onProgress: (m: string) => void): Promise<void> {
  const pdfjs = await import('pdfjs-dist');
  pdfjs.GlobalWorkerOptions.workerSrc = (await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default;
  const task = pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) });
  const doc = await task.promise;
  try {
    for (let n = 1; n <= doc.numPages; n++) {
      onProgress(`${file.name}: page ${n} of ${doc.numPages}`);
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
      const text = lines.filter(Boolean);
      // An image of the page keeps diagrams, plots and equations the text layer loses.
      const base = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: Math.min(2, 1400 / base.width) });
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(viewport.width);
      canvas.height = Math.round(viewport.height);
      await page.render({ canvas, canvasContext: canvas.getContext('2d')!, viewport }).promise;
      const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', 0.85));
      const heading = text[0] && text[0].length < 90 ? text[0] : '';
      b.html(`<h3>Page ${n}${heading ? `: ${escape(heading)}` : ''}</h3>`);
      if (blob) await b.figure(blob, `Page ${n}`, heading);
      b.html(text.map((l) => `<p>${escape(l)}</p>`).join('\n'));
      page.cleanup();
    }
  } finally {
    await task.destroy();
  }
}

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

async function pptxBlocks(file: File, b: Blocks, onProgress: (m: string) => void): Promise<string | null> {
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

  for (const [i, path] of slides.entries()) {
    onProgress(`${file.name}: slide ${i + 1} of ${slides.length}`);
    const xml = (await zip.text(path)) ?? '';
    const paras = pptxParagraphs(xml);
    const slideRels = rels(await zip.text(path.replace(/slides\/(slide\d+\.xml)$/, 'slides/_rels/$1.rels')));
    const heading = paras[0] && paras[0].length < 100 ? paras[0] : '';
    b.html(`<h3>Slide ${i + 1}${heading ? `: ${escape(heading)}` : ''}</h3>`);
    b.html(paras.slice(heading ? 1 : 0).map((p) => `<p>${escape(p).replace(/\n/g, '<br>')}</p>`).join('\n'));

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

    // Speaker notes often carry the explanation the slide only hints at.
    const notesTarget = [...slideRels.values()].find((t) => /notesSlide/.test(t));
    const notes = notesTarget ? await zip.text(resolvePath(path, notesTarget)) : null;
    const noteParas = notes ? pptxParagraphs(notes).filter((p) => !/^\d+$/.test(p)) : [];
    if (noteParas.length) b.html(`<blockquote><p><b>Speaker notes:</b> ${noteParas.map(escape).join('<br>')}</p></blockquote>`);
  }
  return docTitle || null;
}
