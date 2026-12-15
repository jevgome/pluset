import { deflateRawSync } from 'node:zlib';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { memoryStore } from '../src/core/dataStore';
import type { Space } from '../src/core/spaces';
import { listUnits, loadUnit } from '../src/core/storage';
import { useDataStore } from '../src/core/store';
import type { CourseFile } from '../src/huskyct/api';

// HuskyCT stands in: the course's files are `course`, and downloads count themselves.
let course: CourseFile[] = [];
const downloads: string[] = [];
const blobs = new Map<string, ArrayBuffer | string>();
vi.mock('../src/huskyct/api', async (orig) => ({
  ...(await orig<typeof import('../src/huskyct/api')>()),
  walkCourse: async () => ({ nodes: [], complete: true, errors: [] }),
  courseFiles: async () => ({ files: course, complete: true }),
  downloadFile: async (_ref: unknown, f: CourseFile) => {
    downloads.push(f.fileName);
    return new File([blobs.get(f.key) ?? ''], f.fileName);
  },
}));
// Drawing needs a canvas: a "document" here is its text, made into one block.
vi.mock('../src/sources/fileUnits', () => ({
  pdfVersion: (base: string) => `${base}|pages3`,
  fileToUnit: async (file: File) => ({ label: 'x', title: file.name, assets: [], blocks: [{ kind: 'text', id: 1, caption: '', activityType: null, body: { html: await file.text(), images: [] } }] }),
}));
vi.mock('../src/sources/slideRender', () => ({ slideMode: async () => 'text', slideVersion: (base: string, mode: string) => ({ version: `${base}|${mode}` }) }));

const { huskyctAdapter, zipEntries } = await import('../src/sources/huskyct');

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

const file = (key: string, fileName: string, version = 'v1'): CourseFile => ({ key, contentId: key, attachmentId: 'a', fileName, version, path: [], itemTitle: fileName });
const space: Space = { id: 'c1', name: 'ME', createdAt: '', sources: [] };
const sync = () =>
  huskyctAdapter.sync!({
    space,
    source: { id: 'h1', kind: 'huskyct', config: { courseUrl: '', host: 'https://lms.uconn.edu', courseId: '_1_1', courseName: 'ME', skip: [] } } as never,
    onProgress: () => {},
    signal: new AbortController().signal,
  });

describe('files in a zip', () => {
  it('reads the PDF, PowerPoint and Word files, leaving out folders and Mac extras', () => {
    expect(zipEntries(['Week 1/', 'Week 1/Lecture 1.pdf', '__MACOSX/Week 1/._Lecture 1.pdf', 'Week 1/._x.pdf', 'notes.docx', 'data.xlsx', 'inner.zip', '.DS_Store', '~$notes.docx'])).toEqual({
      readable: ['Week 1/Lecture 1.pdf', 'notes.docx'],
      other: ['data.xlsx', 'inner.zip'],
    });
  });
});

describe('syncing a course with a zip', () => {
  beforeEach(() => {
    useDataStore(memoryStore());
    downloads.length = 0;
    blobs.clear();
  });

  it('brings in each file inside, and downloads the zip again only when it changes', async () => {
    course = [file('k1', 'Syllabus.pdf'), file('k2', 'Lectures.zip')];
    blobs.set('k1', 'syllabus');
    blobs.set('k2', zip({ 'Lectures/Lecture 1.pdf': 'one', 'Lectures/Lecture 2.pdf': 'two', 'Lectures/data.csv': 'x' }));
    let res = await sync();
    expect([res.added, res.failed]).toEqual([3, []]);
    expect(res.message).toMatch(/Skipped 1 file .*\.csv/);
    const units = await listUnits('c1');
    expect(units.map((u) => u.unit)).toEqual(['Syllabus', 'Lecture 1', 'Lecture 2']);
    expect((await loadUnit('c1', 'Lecture 2'))?.blocks[0]).toMatchObject({ body: { html: 'two' } });

    downloads.length = 0;
    res = await sync();
    expect([res.added, res.updated, res.unchanged]).toEqual([0, 0, 3]);
    expect(downloads).toEqual([]);

    // The instructor replaces the zip: one lecture changed, one gone, one new.
    course = [file('k1', 'Syllabus.pdf'), file('k2', 'Lectures.zip', 'v2')];
    blobs.set('k2', zip({ 'Lectures/Lecture 2.pdf': 'two, fixed', 'Lectures/Lecture 3.pdf': 'three' }));
    res = await sync();
    expect([res.added, res.updated, res.removed]).toEqual([1, 1, 1]);
    expect(downloads).toEqual(['Lectures.zip']);
    expect((await listUnits('c1')).map((u) => u.unit).sort()).toEqual(['Lecture 2', 'Lecture 3', 'Syllabus']);
    expect((await loadUnit('c1', 'Lecture 2'))?.blocks[0]).toMatchObject({ body: { html: 'two, fixed' } });
  });

  it('keeps what a zip brought in when it can’t be read', async () => {
    course = [file('k2', 'Lectures.zip')];
    blobs.set('k2', zip({ 'Lecture 1.pdf': 'one' }));
    await sync();
    course = [file('k2', 'Lectures.zip', 'v2')];
    blobs.set('k2', 'not a zip');
    const res = await sync();
    expect(res.failed[0]).toMatch(/Lectures\.zip: it isn’t a zip file/);
    expect([res.removed, res.unchanged]).toEqual([0, 1]);
    expect((await listUnits('c1')).map((u) => u.unit)).toEqual(['Lecture 1']);
  });
});
