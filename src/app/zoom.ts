// Zooming what's being read: a slider and a reset button in the item's title header. Only the
// item's content scales (its blocks; the title header and the sidebar stay as they are), and the
// column it sits in grows with it, so slides and figures get bigger too. One zoom for every item,
// kept on this device.

import { h } from './dom';

const KEY = 'pluset:zoom';
export const ZOOM_MIN = 50;
export const ZOOM_MAX = 250;
const STEP = 10;

/** The zoom, in percent. */
export function getZoom(): number {
  const z = Number(localStorage.getItem(KEY));
  return Number.isFinite(z) && z >= ZOOM_MIN && z <= ZOOM_MAX ? z : 100;
}

/** Applies the zoom to a viewer (the reading pane): its items' content reads it (styles.css). */
export function applyZoom(viewer: HTMLElement, zoom = getZoom()): void {
  viewer.style.setProperty('--content-zoom', String(zoom / 100));
}

/** Changes the zoom everywhere, keeping each viewer at the same place in what it shows. */
export function setZoom(zoom: number): void {
  const z = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.round(zoom / STEP) * STEP));
  if (z === 100) localStorage.removeItem(KEY);
  else localStorage.setItem(KEY, String(z));
  for (const viewer of document.querySelectorAll<HTMLElement>('.viewer')) {
    const max = viewer.scrollHeight - viewer.clientHeight;
    const at = max > 0 ? viewer.scrollTop / max : 0;
    applyZoom(viewer, z);
    viewer.scrollTop = at * (viewer.scrollHeight - viewer.clientHeight);
  }
  for (const c of document.querySelectorAll<HTMLElement>('.zoom')) showZoom(c, z);
}

function showZoom(control: HTMLElement, z: number) {
  const slider = control.querySelector<HTMLInputElement>('.zoom__slider');
  const value = control.querySelector<HTMLElement>('.zoom__value');
  const reset = control.querySelector<HTMLButtonElement>('.zoom__reset');
  if (slider && Number(slider.value) !== z) slider.value = String(z);
  if (value) value.textContent = `${z}%`;
  if (reset) reset.disabled = z === 100;
}

/** The slider, the zoom in percent and a button back to 100%. */
export function zoomControl(): HTMLElement {
  const slider = h('input', { type: 'range', class: 'zoom__slider', min: String(ZOOM_MIN), max: String(ZOOM_MAX), step: String(STEP), 'aria-label': 'Zoom' }) as HTMLInputElement;
  const value = h('span', { class: 'zoom__value', 'aria-hidden': 'true' });
  const reset = h('button', { type: 'button', class: 'secondary zoom__reset', title: 'Back to 100%' }, 'Reset') as HTMLButtonElement;
  const control = h('div', { class: 'zoom' }, slider, value, reset);
  slider.addEventListener('input', () => setZoom(Number(slider.value)));
  reset.addEventListener('click', () => setZoom(100));
  showZoom(control, getZoom());
  return control;
}
