import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchSectionRaw } from '../src/zybooks/api';

afterEach(() => vi.unstubAllGlobals());

const serve = (routes: Record<string, unknown>) => {
  const asked: string[] = [];
  vi.stubGlobal('fetch', async (url: string) => {
    const path = url.replace('https://zyserver.zybooks.com', '');
    asked.push(path);
    const body = routes[path.split('?')[0]!];
    return body ? new Response(JSON.stringify(body)) : new Response('{}', { status: 404 });
  });
  return asked;
};

describe('fetching a zyBooks section', () => {
  it('asks by the course book’s ID and the section’s ID, from the table of contents', async () => {
    const asked = serve({
      '/v1/zybooks': { success: true, zybooks: [{ zybook_id: 370233, chapters: [{ number: 1, sections: [{ number: 1, canonical_section_id: 29963380 }] }] }] },
      '/v1/zybook/370233/section/29963380': { success: true, section: { content_resources: [] } },
    });
    const raw = await fetchSectionRaw('BOOK_A', 1, 1, []);
    expect(raw).toMatchObject({ section: { content_resources: [] } });
    expect(asked.at(-1)).toBe('/v1/zybook/370233/section/29963380');
  });

  it('says which fields the book has when its ID isn’t among them', async () => {
    serve({ '/v1/zybooks': { success: true, zybooks: [{ code: 'x', course_zybook_id: 5, chapters: [{ number: 1, sections: [{ number: 1, canonical_section_id: 7 }] }] }] } });
    await expect(fetchSectionRaw('BOOK_B', 1, 1, [])).rejects.toThrow(/book’s fields: code, course_zybook_id=5, chapters/);
  });
});
