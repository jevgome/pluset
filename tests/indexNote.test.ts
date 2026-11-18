import { describe, expect, it } from 'vitest';
import { embeddedDocs, linksInSections, noteSection, parseIndexNote, resolveNotePath } from '../src/sources/indexNote';

const INDEX = `---
tags: [class]
---
# ME 2250

Intro: see [[Syllabus]].

## Unit 1
- [[Pipe flow]]
- [[Bernoulli|Energy equation]] and [[Pipe flow]] again
- ![[diagram.png]] and [slides](Slides/Lecture 1.pdf) and [web](https://example.com)

### Week 2
- [Minor losses](<Week 2/Minor losses.md>)
- [[Pumps#Pump curves]]
- [[Pumps#^abc123]]

## Unit 2
- [[Turbulence]]
\`\`\`
[[Not a link]]
\`\`\`
%% [[Hidden]] %%
`;

describe('index note', () => {
  const { links, headings } = parseIndexNote(INDEX);
  it('finds note links in order, once each, skipping files, web links, code and comments', () => {
    expect(links.filter((l) => !l.file).map((l) => `${l.target}${l.heading ? `#${l.heading}` : ''}`)).toEqual([
      'Syllabus', 'Pipe flow', 'Bernoulli', 'Week 2/Minor losses.md', 'Pumps#Pump curves', 'Pumps', 'Turbulence',
    ]);
  });
  it('finds linked PDFs, slides and Word files, ignoring a #page part', () => {
    const { links: docs } = parseIndexNote('- [[Lecture 3.pdf#page=4]]\n- ![[Week 5.pptx]]\n- [notes](<Handouts/Lab%201.docx>)\n- [[Lecture 3.pdf]]\n- ![[plot.png]]');
    expect(docs.map((l) => [l.target, l.heading, l.file])).toEqual([['Lecture 3.pdf', null, true], ['Week 5.pptx', null, true], ['Handouts/Lab 1.docx', null, true]]);
    expect(links.filter((l) => l.file).map((l) => l.target)).toEqual(['Slides/Lecture 1.pdf']);
  });
  it('knows which headings each link sits under', () => {
    expect(links.find((l) => l.heading === 'Pump curves')!.under).toEqual(['ME 2250', 'Unit 1', 'Week 2']);
    expect(headings.map((h) => `${h.path}:${h.links}`)).toEqual(['ME 2250:8', 'ME 2250 › Unit 1:6', 'ME 2250 › Unit 1 › Week 2:3', 'ME 2250 › Unit 2:1']);
  });
  it('filters by chosen headings (none chosen = all)', () => {
    expect(linksInSections(links, []).length).toBe(8);
    expect(linksInSections(links, ['ME 2250 › Unit 1 › Week 2']).map((l) => l.target)).toEqual(['Week 2/Minor losses.md', 'Pumps', 'Pumps']);
    expect(linksInSections(links, ['ME 2250 › Unit 2', 'ME 2250 › Unit 1 › Week 2']).length).toBe(4);
    // Everything but Unit 2: the class heading's own links, plus Unit 1 and below.
    expect(linksInSections(links, ['=ME 2250', 'ME 2250 › Unit 1']).map((l) => l.target)).toEqual(['Syllabus', 'Pipe flow', 'Bernoulli', 'Slides/Lecture 1.pdf', 'Week 2/Minor losses.md', 'Pumps', 'Pumps']);
  });
});

describe('resolving links like Obsidian', () => {
  const notes = ['Classes/ME2250/Pipe flow.md', 'Classes/ME2250/Week 2/Minor losses.md', 'Classes/CHEM/Pipe flow.md', 'Pumps.md', 'Index/ME2250.md'];
  it('by path, relative path, or name (nearest first)', () => {
    expect(resolveNotePath('Index/ME2250.md', 'Pumps', notes)).toBe('Pumps.md');
    expect(resolveNotePath('Classes/ME2250/Index.md', 'Week 2/Minor losses.md', notes)).toBe('Classes/ME2250/Week 2/Minor losses.md');
    expect(resolveNotePath('Classes/ME2250/Index.md', 'Pipe flow', notes)).toBe('Classes/ME2250/Pipe flow.md');
    expect(resolveNotePath('Index/ME2250.md', 'Classes/CHEM/Pipe flow', notes)).toBe('Classes/CHEM/Pipe flow.md');
    expect(resolveNotePath('Index/ME2250.md', 'pumps', notes)).toBe('Pumps.md');
    expect(resolveNotePath('Index/ME2250.md', 'Nope', notes)).toBeNull();
  });
});

describe('note sections', () => {
  const md = '# Pumps\nintro\n## Pump curves\ncurve text\n### Detail\nmore\n```\n## not a heading\n```\n## Cavitation\nbubbles';
  it('takes a heading down to the next heading of its level', () => {
    expect(noteSection(md, 'Pump curves')).toBe('## Pump curves\ncurve text\n### Detail\nmore\n```\n## not a heading\n```');
    expect(noteSection(md, 'cavitation')).toBe('## Cavitation\nbubbles');
    expect(noteSection(md, 'Missing')).toBeNull();
  });
});

describe('documents embedded in a note', () => {
  it('finds embedded PDFs, slides and Word files, not plain links, pictures or code', () => {
    const md = '# L4\n![[Lecture 4.pdf]]\n![[Lecture 4.pdf#page=3]]\n![slides](<Slides/Week 5.pptx>)\n![h](Handouts/Lab%201.docx)\n[[Other.pdf]]\n![[plot.png]]\n`![[code.pdf]]`\n%%![[hidden.pdf]]%%';
    expect(embeddedDocs(md)).toEqual(['Lecture 4.pdf', 'Slides/Week 5.pptx', 'Handouts/Lab 1.docx']);
  });
});
