// Renders a normalized section for the capture viewer.
// By design this never shows answers, solutions or generator code for the
// book's own activities: those are graded. Challenge activities get a practice
// panel that generates *new* versions, with solutions available after an attempt.

import type { Block, ChallengeBlock, ChallengeElement, Section } from '../core/model';
import { sectionLabel, titleAddsToLabel } from '../core/model';
import { challengeTextEl, h, inRows, richEl, typeset, type Child } from './dom';
import { pagerEl } from './pager';
import { zoomControl } from './zoom';
import { setUpSlide } from './textLayer';
import { practicePanel } from './practice';
import { zyAnimationEl } from './zyAnimation';

export { h };

/** Typesets a block rendered with renderSection's `mathLater`, once. */
export function typesetBlock(el: HTMLElement): void {
  if (el.dataset.typeset) return;
  el.dataset.typeset = '1';
  typeset(el);
}

/** Shown where a challenge value is randomized each attempt (${var} in the template). */
const PLACEHOLDER = '▢';
const fillPlaceholders = (s: string) => s.replace(/\$\{\s*[A-Za-z_]\w*\s*\}/g, PLACEHOLDER);

function card(kindLabel: string, caption: string, modifier: string, ...body: Child[]): HTMLElement {
  return h(
    'section',
    { class: `zy-card zy-card--${modifier}` },
    h('header', { class: 'zy-card__header' }, h('span', { class: 'zy-card__kind' }, kindLabel), caption ? h('span', { class: 'zy-card__caption' }, caption) : null),
    ...body,
  );
}

function capturedNote(items: string[]): HTMLElement {
  return h('p', { class: 'zy-captured' }, `Captured for generation: ${items.join(', ')}.`);
}

function challengeElement(el: ChallengeElement): HTMLElement | null {
  switch (el.type) {
    case 'text': {
      const text = (el.text ?? '').trim();
      if (!text || text === 'add text') return null;
      return challengeTextEl(fillPlaceholders(text));
    }
    case 'shortanswer':
      return h('span', { class: 'zy-blank', title: fillPlaceholders(el.ariaLabel ?? 'Answer') });
    case 'dropdown':
      return h('span', { class: 'zy-blank zy-blank--dropdown', title: fillPlaceholders(el.ariaLabel ?? 'Choose') }, '▾');
    case 'image':
      if (!el.image) return null;
      return h('figure', { class: 'zy-ch-figure' }, h('div', { class: 'zy-img-missing' }, 'Figure (challenge images aren’t downloaded yet)'), el.image.alt ? h('figcaption', {}, el.image.alt) : null);
    case 'table':
      return h('p', { class: 'zy-muted' }, '[Table]');
    default:
      return h('p', { class: 'zy-muted' }, `[${el.type || 'unknown'} element]`);
  }
}

function renderChallenge(b: ChallengeBlock, section: Section): HTMLElement {
  const codeLines = [b.sharedCode, ...b.levels.map((l) => l.code)].join('\n').split('\n').filter((l) => l.trim()).length;
  const levels = b.levels.map((level) =>
    h(
      'div',
      { class: 'zy-level' },
      h('h4', { class: 'zy-level__title' }, `${level.name}${b.levels.length > 1 ? ` of ${b.levels.length}` : ''}`),
      ...level.questions.flatMap((q) => inRows(q.elements, challengeElement)),
    ),
  );
  return card(
    'Challenge activity',
    b.caption,
    'challenge',
    ...levels,
    h('p', { class: 'zy-muted' }, `${PLACEHOLDER} = a value that is randomized each attempt.`),
    capturedNote([`generator code (${codeLines} lines)`, 'answer rules', 'solution templates']),
    practicePanel(b, { space: section.space, itemPrefix: `${section.unit}:${b.id}` }),
  );
}

function renderBlock(b: Block, section: Section): HTMLElement {
  switch (b.kind) {
    case 'text':
      return richEl(b.body, 'zy-text');
    case 'container':
      // Slides follow one another like pages in a PDF reader: no box or header.
      if (b.variant === 'Slide') {
        const body = richEl(b.body);
        setUpSlide(body, !!b.label?.startsWith('Slide'));
        return h('section', { class: 'zy-slide', 'aria-label': [b.label, b.caption].filter(Boolean).join(': ') }, body);
      }
      return h(
        'section',
        { class: `zy-container zy-container--${b.variant.toLowerCase().replace(/\W+/g, '-')}`, ...(b.anchor ? { id: b.anchor } : {}) },
        h('header', { class: 'zy-container__header' }, h('span', { class: 'zy-card__kind' }, b.label ? `${b.variant} ${b.label}` : b.variant), b.caption ? h('span', { class: 'zy-card__caption' }, b.caption) : null),
        richEl(b.body),
      );
    case 'multipleChoice':
      return card(
        'Participation activity',
        b.caption,
        'participation',
        h(
          'ol',
          { class: 'zy-questions' },
          ...b.questions.map((q) =>
            h('li', {}, richEl(q.prompt), h('ul', { class: 'zy-choices' }, ...q.choices.map((c) => h('li', {}, richEl(c.label))))),
          ),
        ),
        capturedNote(['correct choices', 'explanations']),
      );
    case 'shortAnswer':
      return card(
        'Participation activity',
        b.caption,
        'participation',
        h('ol', { class: 'zy-questions' }, ...b.questions.map((q) => h('li', {}, richEl(q.prompt)))),
        capturedNote(['accepted answers', 'hints', 'explanations']),
      );
    case 'animation': {
      const images = b.images ?? {};
      // The book's animation to play, with its text description folded away under it.
      if (b.xml) {
        const desc = h('details', { class: 'zy-anim-text' }, h('summary', {}, 'Text description'), richEl(b.description || '(No description provided.)', 'zy-anim-desc'));
        return card('Animation', b.caption, 'animation', zyAnimationEl(b.xml, (id) => images[id] ?? null), desc);
      }
      return card('Animation', b.caption, 'animation', richEl(b.description || '(No description provided.)', 'zy-anim-desc'));
    }
    case 'definitionMatch': {
      const sorted = (xs: string[]) => [...xs].sort((a, c) => a.localeCompare(c));
      return card(
        'Matching activity',
        b.caption,
        'participation',
        h(
          'div',
          { class: 'zy-match' },
          h('div', {}, h('h4', {}, 'Terms'), h('ul', {}, ...sorted(b.terms.map((t) => t.term)).map((t) => h('li', {}, richEl(t))))),
          h('div', {}, h('h4', {}, 'Definitions'), h('ul', {}, ...sorted(b.terms.map((t) => t.definition)).map((d) => h('li', {}, richEl(d))))),
        ),
        capturedNote(['correct pairs', 'explanations']),
      );
    }
    case 'challenge':
      return renderChallenge(b, section);
    case 'unknown':
      return card('Unsupported content', b.caption, 'unknown', h('p', { class: 'zy-muted' }, `Type “${b.resourceType}”${b.tool ? `, tool “${b.tool}”` : ''}. This won’t be used for generation yet.`));
  }
}

export function summarize(section: Section) {
  const count = (pred: (b: Block) => boolean) => section.blocks.filter(pred).length;
  return {
    participation: count((b) => b.activityType === 'participation'),
    challenge: count((b) => b.kind === 'challenge'),
    figures: section.blocks.reduce((n, b) => n + ('body' in b ? b.body.images.length : 0), 0),
    unsupported: count((b) => b.kind === 'unknown'),
  };
}

/**
 * `mathLater`: typeset only the title and summary now, and leave each block's math (class
 * zy-block) to typesetBlock, for the caller to do when the block is about to be seen.
 */
export function renderSection(section: Section, { mathLater = false }: { mathLater?: boolean } = {}): HTMLElement {
  const s = summarize(section);
  const title = titleAddsToLabel(sectionLabel(section), section.title) ? `${sectionLabel(section)} ${section.title}` : sectionLabel(section);
  // A run of pages (slides, a PDF): a page counter with arrows in the title header instead of a summary line.
  const pages = section.zyBook ? 0 : section.blocks.filter((b) => b.kind === 'container' && b.variant === 'Slide').length;
  const root = h(
    'article',
    { class: 'zy-section' },
    // The title, then zoom (for the content below), then the page counter for a run of pages.
    h('h2', { class: 'zy-section__title' }, h('span', { class: 'zy-section__name' }, title), zoomControl(), pages ? pagerEl(pages) : null),
    pages
      ? null
      : h(
          'p',
          { class: 'zy-section__summary' },
          section.zyBook
            ? `${s.participation} participation activities · ${s.challenge} challenge activities · ${s.figures} images` + (s.unsupported ? ` · ${s.unsupported} unsupported` : '')
            : `${s.figures} image${s.figures === 1 ? '' : 's'}`,
        ),
    ...section.blocks.map((b) => {
      const el = renderBlock(b, section);
      el.classList.add('zy-block');
      return el;
    }),
  );
  if (!mathLater) typeset(root);
  else for (const el of root.children) if (!el.classList.contains('zy-block')) typeset(el as HTMLElement);
  return root;
}
