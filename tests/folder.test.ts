import { describe, expect, it } from 'vitest';
import { joinPath, resolveImagePath } from '../src/sources/folder';
import { fromObsidian, markdownImageRefs, markdownToHtml } from '../src/sources/markdown';

describe('Obsidian syntax', () => {
  it('turns image embeds into images and note links into text', () => {
    expect(fromObsidian('![[Pasted image 2026.png]]')).toBe('![](<Pasted image 2026.png>)');
    expect(fromObsidian('![[plot.png|300]]')).toBe('![](<plot.png>)');
    expect(fromObsidian('![[plot.png|Moody chart]]')).toBe('![Moody chart](<plot.png>)');
    expect(fromObsidian('See [[Bernoulli]] and [[Pipe flow|pipes]].')).toBe('See Bernoulli and pipes.');
    expect(fromObsidian('![[Other note]]')).toBe('*Other note*');
    expect(fromObsidian('a %%hidden%% b')).toBe('a  b');
  });

  it('leaves code alone', () => {
    expect(fromObsidian('`[[1, 2]]` and\n```py\nx = [[1, 2]]\n```')).toBe('`[[1, 2]]` and\n```py\nx = [[1, 2]]\n```');
  });

  it('lists image references, decoding paths', () => {
    expect(markdownImageRefs('![a](img/one.png)\n![[two three.png]]\n![b](my%20pic.jpg "t")\n`![c](no.png)`\n![a](img/one.png)')).toEqual(['img/one.png', 'two three.png', 'my pic.jpg']);
  });

  it('renders paths with spaces through the image option', () => {
    const html = markdownToHtml('![[my plot.png]]', { image: (src) => (src === 'my plot.png' ? 'asset:x/1' : null) });
    expect(html).toBe('<p><img src="asset:x/1" alt=""></p>');
  });
});

describe('finding a note’s pictures in the folder', () => {
  const paths = ['Week 1/img/flow.png', 'attachments/Pasted image 1.png', 'Week 2/flow.png', 'Diagram.PNG'];
  it('joins relative paths and refuses to leave the folder', () => {
    expect(joinPath('a/b', '../c.png')).toBe('a/c.png');
    expect(joinPath('a', './x/y.png')).toBe('a/x/y.png');
    expect(joinPath('', '../x.png')).toBeNull();
  });
  it('resolves relative to the note, then the folder, then by name', () => {
    expect(resolveImagePath('Week 1/Lecture.md', 'img/flow.png', paths)).toBe('Week 1/img/flow.png');
    expect(resolveImagePath('Week 1/Lecture.md', 'attachments/Pasted image 1.png', paths)).toBe('attachments/Pasted image 1.png');
    expect(resolveImagePath('Week 1/Lecture.md', 'Pasted image 1.png', paths)).toBe('attachments/Pasted image 1.png');
    expect(resolveImagePath('Week 2/Notes.md', 'flow.png', paths)).toBe('Week 2/flow.png');
    expect(resolveImagePath('Notes.md', 'diagram.png', paths)).toBe('Diagram.PNG');
    expect(resolveImagePath('Notes.md', 'missing.png', paths)).toBeNull();
  });
});
