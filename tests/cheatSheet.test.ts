import { deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { cheatSheetInstructions, cleanSheet, guideContent, pickImages, revisionInstructions } from '../src/ai/cheatSheet';
import type { BookImage } from '../src/ai/context';
import { DEFAULT_SETTINGS } from '../src/ai/settings';
import { docxXmlToText, zipEntryText, type StudyGuide } from '../src/ai/studyGuide';

/** A minimal ZIP archive with the given (deflated) entries. */
function zip(entries: Record<string, string>): ArrayBuffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(entries)) {
    const nameBuf = Buffer.from(name);
    const data = deflateRawSync(Buffer.from(text));
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(text.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(text.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, nameBuf, data);
    centrals.push(central, nameBuf);
    offset += 30 + nameBuf.length + data.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(Object.keys(entries).length, 8);
  eocd.writeUInt16LE(Object.keys(entries).length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  const all = Buffer.concat([...locals, cd, eocd]);
  return all.buffer.slice(all.byteOffset, all.byteOffset + all.length) as ArrayBuffer;
}

const DOC = `<w:document><w:body>
<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Exam 2 &amp; topics</w:t></w:r></w:p>
<w:p><w:r><w:t xml:space="preserve">Bernoulli: </w:t></w:r><m:oMath><m:r><m:t>p+ρV²/2</m:t></m:r></m:oMath><w:r><w:tab/><w:t>(8.5)</w:t></w:r></w:p>
</w:body></w:document>`;

describe('study guide files', () => {
  it('reads Word paragraphs, including equation text', () => {
    expect(docxXmlToText(DOC)).toBe('Exam 2 & topics\nBernoulli: p+ρV²/2\t(8.5)');
  });

  it('finds a deflated entry in a ZIP archive', async () => {
    const buf = zip({ '[Content_Types].xml': '<Types/>', 'word/document.xml': DOC });
    expect(await zipEntryText(buf, 'word/document.xml')).toBe(DOC);
    expect(await zipEntryText(buf, 'missing.xml')).toBeNull();
  });
});

describe('cheat sheet', () => {
  const guide: StudyGuide = { name: 'guide.pdf', text: 'Topic 1', pdf: 'JVBERi0=', image: null, pages: 2 };

  it('sends the PDF itself to both providers, or its text when sending files is off', () => {
    for (const provider of ['anthropic', 'claude-code'] as const) {
      expect(guideContent(guide, { ...DEFAULT_SETTINGS, provider }).some((p) => p.type === 'document')).toBe(true);
    }
    const text = guideContent(guide, { ...DEFAULT_SETTINGS, sendImages: false });
    expect(text).toHaveLength(1);
    expect((text[0] as { text: string }).text).toContain('Topic 1');
  });

  it('refuses an image-only guide when sending files is off', () => {
    const img: StudyGuide = { ...guide, text: '', pdf: null, image: { mediaType: 'image/png', data: 'x' } };
    expect(guideContent(img, DEFAULT_SETTINGS).some((p) => p.type === 'image')).toBe(true);
    expect(() => guideContent(img, { ...DEFAULT_SETTINGS, sendImages: false })).toThrow(/image/);
  });

  it('cleans model output', () => {
    const sheet = cleanSheet({
      title: '',
      groups: [
        { heading: 'Flow', items: [{ kind: 'equation', name: 'Bernoulli', latex: '\\[p + \\rho V^2/2\\]', text: '', conditions: ['steady', ''], source: '8.5' }] },
        { heading: 'Empty', items: [{ kind: 'concept', name: '', latex: '', text: '', conditions: [], source: '' }] },
      ],
    });
    expect(sheet.title).toBe('Cheat sheet');
    expect(sheet.groups).toHaveLength(1);
    expect(sheet.groups[0]!.items[0]).toMatchObject({ latex: 'p + \\rho V^2/2', conditions: ['steady'] });
    expect(sheet.missing_topics).toEqual([]);
  });

  it('scopes the request to the guide and the student instructions', () => {
    const text = cheatSheetInstructions({ hasGuide: true, sections: ['8.4', '8.5'], focus: 'Part B only', columns: 4 });
    expect(text).toContain('study guide sets the main topics');
    expect(text).toContain('practice exam');
    expect(text).toContain('other important equations from sections 8.4, 8.5');
    expect(text).toContain('instructions for this sheet: "Part B only"');
    expect(text).toContain('4 narrow columns');
    expect(text).toContain('at most two pages');
  });

  it('asks for the whole sheet back with the change made and the rest kept', () => {
    const sheet = { title: 'Fluids', groups: [{ heading: 'Bernoulli', items: [] }], missing_topics: [] };
    const text = revisionInstructions({ sheet, request: 'Add head loss', added: ['section 8.6', 'the file "exam.pdf"'] }, 3);
    expect(text).toContain('<current_sheet>\n{"title":"Fluids"');
    expect(text).toContain('The student asks for this change: "Add head loss"');
    expect(text).toContain('Material added for this revision: section 8.6; the file "exam.pdf".');
    expect(text).toContain('within 3 pages');
    expect(text).toContain('missing_topics');
  });

  it('sizes the sheet to the page limit', () => {
    const one = cheatSheetInstructions({ hasGuide: false, sections: ['1.1'], focus: '', columns: 4, pages: 1 });
    expect(one).toContain('at most one page');
    expect(one).toContain('25 to 45 items');
    const four = cheatSheetInstructions({ hasGuide: false, sections: ['1.1'], focus: '', columns: 4, pages: 4 });
    expect(four).toContain('at most four pages');
    expect(four).toContain('100 to 180 items');
    expect(four).toContain('5,000 to 7,000 words');
  });
});

describe('cheat sheet pictures', () => {
  const img = (id: string, textChars: number, url = `asset:${id}`): BookImage => ({ id, url, label: `Slide ${id}`, caption: '', section: 'L1', textChars });

  it('sends the pages with the least text (handwriting, scans) first, in reading order', () => {
    const images = [img('typed1', 900), img('ink1', 0), img('typed2', 1200), img('fig', 40), img('ink2', 3)];
    expect(pickImages(images, 3).map((i) => i.id)).toEqual(['ink1', 'fig', 'ink2']);
    expect(pickImages(images).map((i) => i.id)).toEqual(['typed1', 'ink1', 'typed2', 'fig', 'ink2']);
  });

  it('sends a picture used twice once', () => {
    expect(pickImages([img('a', 0, 'asset:same'), img('b', 0, 'asset:same')]).map((i) => i.id)).toEqual(['a']);
  });
});
