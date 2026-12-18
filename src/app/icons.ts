// Line icons (drawn on a 24-unit grid, like Tickbox's and Obsidian's) for the sidebar's buttons,
// and the tooltip that names what an icon button does when it's hovered or focused.

const PATHS = {
  plus: '<path d="M12 5v14M5 12h14"/>',
  pencil: '<path d="M21.17 6.81a1 1 0 0 0-3.99-3.99L3.84 16.17a2 2 0 0 0-.5.83l-1.32 4.35a.5.5 0 0 0 .62.62l4.35-1.32a2 2 0 0 0 .83-.5z"/><path d="m15 5 4 4"/>',
  trash: '<path d="M3 6h18M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M10 11v6M14 11v6"/>',
  link: '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>',
  upload: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m17 8-5-5-5 5M12 3v12"/>',
  refresh: '<path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/>',
  settings: '<path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/>',
  x: '<path d="M18 6 6 18M6 6l12 12"/>',
  chevron: '<path d="m9 6 6 6-6 6"/>',
  eye: '<path d="M2.06 12.35a1 1 0 0 1 0-.7 10.75 10.75 0 0 1 19.88 0 1 1 0 0 1 0 .7 10.75 10.75 0 0 1-19.88 0"/><circle cx="12" cy="12" r="3"/>',
  eyeOff: '<path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68"/><path d="M6.61 6.61A13.53 13.53 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61"/><path d="M14.12 14.12a3 3 0 1 1-4.24-4.24"/><path d="m2 2 20 20"/>',
  play: '<path d="M7 4.5v15a1 1 0 0 0 1.5.86l12-7.5a1 1 0 0 0 0-1.72l-12-7.5A1 1 0 0 0 7 4.5z"/>',
  sparkles: '<path d="M11 3.5 12.9 8.6 18 10.5l-5.1 1.9L11 17.5l-1.9-5.1L4 10.5l5.1-1.9z"/><path d="M19 15v5M16.5 17.5h5"/>',
  summary: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7z"/><path d="M14 2v4a2 2 0 0 0 2 2h4M16 13H8M16 17H8M10 9H8"/>',
  target: '<circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="2"/>',
  sheet: '<rect x="8" y="2" width="8" height="4" rx="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><path d="M12 11h4M12 16h4M8 11h.01M8 16h.01"/>',
  chat: '<path d="M7.9 20A9 9 0 1 0 4 16.1L2 22z"/><path d="M8 12h.01M12 12h.01M16 12h.01"/>',
  send: '<path d="m22 2-7 20-4-9-9-4z"/><path d="M22 2 11 13"/>',
  stop: '<rect x="6" y="6" width="12" height="12" rx="2"/>',
} as const;

export type IconName = keyof typeof PATHS;

/** Fixed markup only: the paths above. */
export const iconSvg = (name: IconName) =>
  `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${PATHS[name]}</svg>`;

/** Names what an icon button does: read aloud by screen readers, shown on hover. */
export function setTip(el: HTMLElement, label: string) {
  el.dataset.tip = label;
  el.setAttribute('aria-label', label);
}

/** A button showing only an icon, with `label` on hover. */
export function iconButton(name: IconName, label: string, cls = ''): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = `icon-btn ${cls}`.trim();
  b.innerHTML = iconSvg(name); // fixed markup
  setTip(b, label);
  return b;
}

/** Fills in the icon of every `<button data-icon="…" data-tip="…">` under `root`. */
export function fillIcons(root: HTMLElement) {
  for (const b of root.querySelectorAll<HTMLElement>('[data-icon]')) {
    b.innerHTML = iconSvg(b.dataset.icon as IconName); // fixed markup
    b.classList.add('icon-btn');
    setTip(b, b.dataset.tip ?? '');
  }
}

/**
 * Shows the label of whatever `[data-tip]` element under `root` is hovered or focused, in a small
 * bubble below it (above, if there's no room), kept inside `root`.
 */
export function installTooltips(root: HTMLElement, host: HTMLElement, signal: AbortSignal) {
  const tip = document.createElement('div');
  tip.className = 'tooltip';
  tip.setAttribute('role', 'tooltip');
  tip.hidden = true;
  host.append(tip);
  let current: HTMLElement | null = null;
  let timer = 0;

  function place(target: HTMLElement) {
    tip.textContent = target.dataset.tip ?? '';
    tip.hidden = false;
    const t = target.getBoundingClientRect();
    const box = root.getBoundingClientRect();
    const w = tip.offsetWidth;
    const hgt = tip.offsetHeight;
    const gap = 6;
    let left = t.left + t.width / 2 - w / 2;
    left = Math.max(box.left + 6, Math.min(left, box.right - w - 6));
    let top = t.bottom + gap;
    if (top + hgt > box.bottom - 6) top = t.top - gap - hgt;
    // The tooltip is position: fixed, but a containing ancestor (e.g. one with containment) can
    // move its origin: place it, see where it landed, and correct by the difference.
    tip.style.left = `${left}px`;
    tip.style.top = `${top}px`;
    const got = tip.getBoundingClientRect();
    tip.style.left = `${left + (left - got.left)}px`;
    tip.style.top = `${top + (top - got.top)}px`;
  }
  function show(target: HTMLElement, delay: number) {
    if (current === target) return;
    current = target;
    clearTimeout(timer);
    timer = window.setTimeout(() => current === target && target.isConnected && place(target), delay);
  }
  function hide() {
    current = null;
    clearTimeout(timer);
    tip.hidden = true;
  }
  const tipTarget = (e: Event) => (e.target instanceof Element ? e.target.closest<HTMLElement>('[data-tip]') : null);
  root.addEventListener('mouseover', (e) => {
    const t = tipTarget(e);
    if (t && root.contains(t)) show(t, tip.hidden ? 350 : 0);
    else hide();
  }, { signal });
  root.addEventListener('mouseleave', hide, { signal });
  root.addEventListener('focusin', (e) => {
    const t = tipTarget(e);
    if (t && (e.target as HTMLElement).matches(':focus-visible')) show(t, 0);
  }, { signal });
  root.addEventListener('focusout', hide, { signal });
  root.addEventListener('click', hide, { signal });
  root.addEventListener('scroll', hide, { signal, capture: true });
}
