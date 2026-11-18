import { describe, expect, it } from 'vitest';
import { parseCourseLink } from '../src/huskyct/api';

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
