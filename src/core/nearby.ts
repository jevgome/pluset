// Work done only for what's near the reading position: a long item (a 700-page textbook is one
// item, each page a picture with its words over it) can't have every page's picture and words
// loaded at once without running out of memory. Pages are loaded as they come within a few
// screens, and let go of again when far away.

/** Within this, a page is loaded... */
export const NEAR = '2500px';
/** ...and beyond this, let go of. */
export const FAR = '12000px';

type Handler = { near?: () => void; far?: () => void };

type Watch = { handlers: Set<Handler>; connected: boolean };
const watched = new Map<Element, Watch>();
let sweeper: ReturnType<typeof setInterval> | null = null;

/**
 * Lets go of elements taken off the page (an item closed): they never come near again, and
 * the observers would otherwise keep them, and what they hold, forever.
 */
function sweep(): void {
  for (const [el, w] of watched) {
    if (el.isConnected) w.connected = true;
    else if (w.connected) {
      watched.delete(el);
      nearObserver?.unobserve(el);
      farObserver?.unobserve(el);
      for (const h of w.handlers) h.far?.();
    }
  }
  if (!watched.size && sweeper) {
    clearInterval(sweeper);
    sweeper = null;
  }
}
let nearObserver: IntersectionObserver | null = null;
let farObserver: IntersectionObserver | null = null;

function observer(margin: string, onEntry: (e: IntersectionObserverEntry, h: Handler) => void): IntersectionObserver {
  // scrollMargin: the margin also counts inside the scrolling viewer (rootMargin alone stops at its edge).
  const options = { root: null, rootMargin: `${margin} 0px`, scrollMargin: `${margin} 0px` } as IntersectionObserverInit;
  return new IntersectionObserver((entries) => {
    for (const e of entries) for (const h of watched.get(e.target)?.handlers ?? []) onEntry(e, h);
  }, options);
}

/**
 * Calls `near` when `el` comes within a few screens of view (again each time it comes back),
 * and `far` when it's well out of view. `el` should keep its size while its content is let go
 * (pictures have their width and height; a block below the screen has a placeholder size).
 * Taken off the page, it gets `far` and is no longer watched. Returns a function that stops watching.
 */
export function whenNear(el: Element, near: () => void, far?: () => void): () => void {
  if (typeof IntersectionObserver === 'undefined') {
    near();
    return () => {};
  }
  nearObserver ??= observer(NEAR, (e, h) => e.isIntersecting && h.near?.());
  farObserver ??= observer(FAR, (e, h) => !e.isIntersecting && h.far?.());
  const h: Handler = { near, far };
  let w = watched.get(el);
  if (!w) watched.set(el, (w = { handlers: new Set(), connected: el.isConnected }));
  w.handlers.add(h);
  sweeper ??= setInterval(sweep, 5000);
  // Observing again is harmless, and reports the element's state anew (so this handler hears it).
  nearObserver.unobserve(el);
  nearObserver.observe(el);
  farObserver.unobserve(el);
  farObserver.observe(el);
  return () => {
    w.handlers.delete(h);
    if (w.handlers.size || watched.get(el) !== w) return;
    watched.delete(el);
    nearObserver?.unobserve(el);
    farObserver?.unobserve(el);
  };
}
