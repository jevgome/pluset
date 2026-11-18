import { describe, expect, it } from 'vitest';
import type { AskQuestion } from '../src/ask/messages';
import { askContent } from '../src/ask/service';

const q: AskQuestion = {
  type: 'pluset:ask:question',
  question: 'Why is the velocity squared?',
  history: [{ question: 'What is h_L?', answer: 'The head loss.' }],
  image: 'data:image/png;base64,AAAA',
  text: 'h_L = K_L \\(V^2/2g\\)',
  context: 'Section 8.5 Minor losses …',
  images: [],
  page: { title: 'Pluset', url: 'chrome-extension://x/app.html' },
};

describe('ask content', () => {
  it('sends the screenshot to a vision model, with the selection text, context and earlier turns', async () => {
    const parts = await askContent(q, true);
    expect(parts.find((p) => p.type === 'image')).toMatchObject({ mediaType: 'image/png', data: 'AAAA' });
    const text = parts.filter((p) => p.type === 'text').map((p) => (p as { text: string }).text).join('\n');
    expect(text).toContain('<selection_text>\nh_L = K_L \\(V^2/2g\\)');
    expect(text).toContain('Section 8.5 Minor losses');
    expect(text).toContain('Q1: What is h_L?\nA1: The head loss.');
    expect(text).toContain("The student's question: Why is the velocity squared?");
  });

  it('sends only text to a text-only model', async () => {
    const parts = await askContent(q, false);
    expect(parts.every((p) => p.type === 'text')).toBe(true);
  });
});
