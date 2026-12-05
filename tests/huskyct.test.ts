import { describe, expect, it } from 'vitest';
import { embeddedFiles, htmlWithFiles, parseCourseLink } from '../src/huskyct/api';

describe('HuskyCT course links', () => {
  it('reads Ultra and Original course view links', () => {
    expect(parseCourseLink('https://lms.uconn.edu/ultra/courses/_123456_1/outline')).toEqual({ host: 'https://lms.uconn.edu', courseId: '_123456_1' });
    expect(parseCourseLink(' https://lms.uconn.edu/ultra/courses/_123456_1/cl/outline?legacyUrl=x ')).toEqual({ host: 'https://lms.uconn.edu', courseId: '_123456_1' });
    expect(parseCourseLink('https://huskyct.uconn.edu/webapps/blackboard/content/listContent.jsp?course_id=_98765_1&content_id=_4_1')).toEqual({ host: 'https://huskyct.uconn.edu', courseId: '_98765_1' });
    expect(parseCourseLink('https://lms.uconn.edu/webapps/blackboard/execute/launcher?type=Course&id=_55_1&url=')).toEqual({ host: 'https://lms.uconn.edu', courseId: '_55_1' });
  });
  it('refuses other sites and links without a course', () => {
    expect(parseCourseLink('https://evil.example/ultra/courses/_1_1/outline')).toBeNull();
    expect(parseCourseLink('http://lms.uconn.edu/ultra/courses/_1_1/outline')).toBeNull();
    expect(parseCourseLink('https://lms.uconn.edu/ultra/stream')).toBeNull();
    expect(parseCourseLink('not a link')).toBeNull();
  });
});

describe('files embedded in Ultra documents', () => {
  const host = 'https://lms.uconn.edu';
  const meta = (name: string, mime: string) =>
    JSON.stringify({ linkName: name, displayName: name, mimeType: mime, render: 'inline' }).replace(/"/g, '&quot;');
  const body = [
    '<div data-layout-row="1"><div data-layout-column="0">',
    `<a data-bbid="a" data-bbfile="${meta('topic1-intro.pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation')}" href="https://lms.uconn.edu/bbcswebdav/pid-14740572-dt-content-rid-201573049_1/xid-201573049_1?Kq3=d4&amp;Vx=179">topic1-intro.pptx</a>`,
    `<a data-bbfile="${meta('diagram.png', 'image/png')}" href="https://lms.uconn.edu/bbcswebdav/xid-5_1">diagram</a>`,
    `<a data-bbfile="${meta('evil.pdf', 'application/pdf')}" href="https://evil.example/bbcswebdav/xid-6_1">x</a>`,
    '<a href="https://lms.uconn.edu/bbcswebdav/xid-7_1">a plain link, not an embedded file</a>',
    `<a data-bbfile="${meta('notes.pdf', 'application/pdf')}" href="/bbcswebdav/pid-1/xid-8_1">notes</a>`,
    '</div></div>',
  ].join('');

  it('finds the embedded documents, with their names and HuskyCT links', () => {
    expect(embeddedFiles(body, host)).toEqual([
      {
        id: 'xid-201573049_1',
        fileName: 'topic1-intro.pptx',
        url: 'https://lms.uconn.edu/bbcswebdav/pid-14740572-dt-content-rid-201573049_1/xid-201573049_1?Kq3=d4&Vx=179',
      },
      { id: 'xid-8_1', fileName: 'notes.pdf', url: 'https://lms.uconn.edu/bbcswebdav/pid-1/xid-8_1' },
    ]);
  });

  it('finds an assignment’s files in its instructions', () => {
    const assignment = {
      id: '_14740605_1',
      title: 'HW6',
      body: '',
      contentHandler: {
        id: 'resource/x-bb-asmt-test-link',
        instructions: `<p><a href="https://lms.uconn.edu/bbcswebdav/pid-30299128-dt-asiobject-rid-211970973_1/xid-211970973_1?Kq=d4&amp;Vx=17" data-bbtype="attachment" data-bbfile="${meta('HW6.pdf', 'application/pdf')}">HW6.pdf</a></p>`,
      },
    };
    expect(embeddedFiles(htmlWithFiles(assignment), host)).toEqual([
      { id: 'xid-211970973_1', fileName: 'HW6.pdf', url: 'https://lms.uconn.edu/bbcswebdav/pid-30299128-dt-asiobject-rid-211970973_1/xid-211970973_1?Kq=d4&Vx=17' },
    ]);
  });

  it('finds nothing in a page without files', () => {
    expect(embeddedFiles('<p>Read chapter 2.</p>', host)).toEqual([]);
  });
});
