// For items that are a run of pages (drawn slides, PDF pages): "3 / 40" beside the title, with
// arrows to the previous and next page, like a PDF reader.

/** The counter and arrows, for the title of an item with `pages` pages (wired up by startPager). */
export function pagerEl(pages: number): HTMLElement {
  const el = document.createElement('div');
  el.className = 'pager';
  const button = (dir: 'prev' | 'next', label: string, glyph: string) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `secondary pager__btn pager__${dir}`;
    b.setAttribute('aria-label', label);
    b.title = label;
    b.textContent = glyph;
    return b;
  };
  const count = document.createElement('span');
  count.className = 'pager__count';
  count.textContent = `1 / ${pages}`;
  el.append(button('prev', 'Previous page', '‹'), count, button('next', 'Next page', '›'));
  return el;
}

/** Keeps the counter in `root` (an item shown in `viewer`) on the page being read, and makes its arrows turn pages. */
export function startPager(root: HTMLElement, viewer: HTMLElement): void {
  const pager = root.querySelector<HTMLElement>('.pager');
  const title = pager?.closest<HTMLElement>('.zy-section__title');
  const pages = [...root.querySelectorAll<HTMLElement>('.zy-slide')];
  if (!pager || !title || !pages.length) return;
  const count = pager.querySelector('.pager__count')!;
  const prev = pager.querySelector<HTMLButtonElement>('.pager__prev')!;
  const next = pager.querySelector<HTMLButtonElement>('.pager__next')!;

  // A page turned with the arrows stays the current page until the reader scrolls themselves
  // (near the end, the last pages can't all reach the top).
  let turned: { page: number; top: number } | null = null;
  let current = 0;

  const show = (i: number) => {
    current = i;
    count.textContent = `${i + 1} / ${pages.length}`;
    prev.disabled = i === 0;
    next.disabled = i === pages.length - 1;
  };

  /** The page being read: the last one whose top is in the upper third of the view. */
  const reading = () => {
    if (turned && Math.abs(viewer.scrollTop - turned.top) < 2) return turned.page;
    turned = null;
    if (viewer.scrollTop + viewer.clientHeight >= viewer.scrollHeight - 2) return pages.length - 1;
    const below = title.getBoundingClientRect().bottom;
    const line = below + (viewer.getBoundingClientRect().bottom - below) / 3;
    let i = 0;
    pages.forEach((p, k) => {
      if (p.getBoundingClientRect().top <= line) i = k;
    });
    return i;
  };

  const go = (i: number) => {
    const page = pages[Math.max(0, Math.min(pages.length - 1, i))]!;
    viewer.scrollTop += page.getBoundingClientRect().top - title.getBoundingClientRect().bottom - 8;
    turned = { page: pages.indexOf(page), top: viewer.scrollTop };
    show(turned.page);
  };
  prev.addEventListener('click', () => go(current - 1));
  next.addEventListener('click', () => go(current + 1));

  let queued = false;
  const onScroll = () => {
    if (!root.isConnected) return viewer.removeEventListener('scroll', onScroll);
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      if (root.isConnected) show(reading());
    });
  };
  viewer.addEventListener('scroll', onScroll, { passive: true });
  show(reading());
}
