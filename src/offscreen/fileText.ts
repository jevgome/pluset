// Reads files linked from a course page (for Ask about the whole page): downloads each with
// the student's login and pulls out its text. Runs in the offscreen document, where pdf.js can
// start its worker and the extension's host permissions let it follow HuskyCT's file redirects.

import type { PageFile, PageFileLink } from '../ask/messages';
import { readZip } from '../core/zip';
import { readStudyGuide } from '../ai/studyGuide';
import { pptxParagraphs } from '../sources/fileUnits';

const MAX_BYTES = 30 * 1024 * 1024;
/** Per file, so one long deck doesn't crowd out the rest. */
const MAX_TEXT = 40_000;

const clip = (s: string) => (s.length > MAX_TEXT ? `${s.slice(0, MAX_TEXT)}\n[…the rest of the file was cut off]` : s);

/** A PowerPoint file's text, slide by slide. */
async function pptxText(data: ArrayBuffer): Promise<string> {
  const zip = readZip(data);
  if (!zip) throw new Error('not a readable PowerPoint file');
  const slides = zip.names
    .filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n))
    .sort((a, b) => Number(/\d+/.exec(a.slice(16))) - Number(/\d+/.exec(b.slice(16))));
  const out: string[] = [];
  for (const [i, path] of slides.entries()) {
    const paras = pptxParagraphs((await zip.text(path)) ?? '');
    if (paras.length) out.push(`Slide ${i + 1}:\n${paras.join('\n')}`);
  }
  return out.join('\n\n');
}

/** The file's name from the download, when the link didn't say. */
function nameFrom(res: Response, fallback: string): string {
  const cd = res.headers.get('content-disposition') ?? '';
  const m = /filename\*=UTF-8''([^;]+)|filename="?([^";]+)"?/i.exec(cd);
  const name = m ? decodeURIComponent((m[1] ?? m[2])!).trim() : '';
  return /\.[a-z0-9]{2,5}$/i.test(fallback) || !name ? fallback : name;
}

async function readOne(link: PageFileLink): Promise<PageFile> {
  try {
    const res = await fetch(link.url, { credentials: 'include' });
    if (!res.ok) throw new Error(`HuskyCT answered ${res.status}`);
    const type = res.headers.get('content-type') ?? '';
    const name = nameFrom(res, link.name);
    if (type.includes('text/html') && !/\.html?$/i.test(name)) throw new Error('HuskyCT sent a page instead of the file (log in to HuskyCT and try again)');
    const blob = await res.blob();
    if (blob.size > MAX_BYTES) throw new Error('larger than 30 MB');
    const ext = (name.split('.').pop() ?? '').toLowerCase();
    if (ext === 'pptx' || type.includes('presentationml')) return { name, text: clip(await pptxText(await blob.arrayBuffer())) };
    const asName = /\.[a-z0-9]{2,5}$/i.test(name) ? name : `${name}${type.includes('pdf') ? '.pdf' : type.includes('wordprocessingml') ? '.docx' : ''}`;
    const guide = await readStudyGuide(new File([blob], asName, { type: blob.type }));
    if (!guide.text.trim()) return { name, text: '', error: guide.image ? 'an image (not read)' : 'no text in it (perhaps a scan)' };
    return { name, text: clip(guide.text) };
  } catch (e) {
    return { name: link.name, text: '', error: e instanceof Error ? e.message : String(e) };
  }
}

export async function readPageFiles(links: PageFileLink[]): Promise<PageFile[]> {
  return Promise.all(links.map(readOne));
}
