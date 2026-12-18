// Saving generated documents: a download, a self-contained HTML file (KaTeX fonts
// inlined so it works offline), or the print dialog for "Save as PDF".

import { toBase64 } from '../ai/studyGuide';
import { h } from './dom';

export function downloadFile(name: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const a = h('a', { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

let katexCssPromise: Promise<string> | null = null;

/**
 * KaTeX's CSS from the page's stylesheets, with its woff2 fonts inlined so the file works offline.
 * In Obsidian every rule is nested in `.pluset-view { … }` (vite.obsidian.config.ts) and the fonts
 * are already data: URLs: the nested rules are taken out of that scope (the saved page has no
 * .pluset-view), and inlined fonts are kept as they are.
 */
export function katexCss(): Promise<string> {
  katexCssPromise ??= (async () => {
    const out: string[] = [];
    const collect = async (rules: CSSRuleList, base: string) => {
      for (const rule of [...rules]) {
        if (rule instanceof CSSFontFaceRule) {
          if (!/KaTeX/i.test(rule.style.getPropertyValue('font-family'))) continue;
          if (/url\(\s*["']?data:font\/woff2/i.test(rule.cssText)) {
            out.push(rule.cssText);
            continue;
          }
          const m = /url\(\s*["']?([^"')]+\.woff2[^"')]*)["']?\s*\)/.exec(rule.cssText);
          if (!m) continue;
          const res = await fetch(new URL(m[1]!, base));
          if (!res.ok) continue;
          const data = toBase64(new Uint8Array(await res.arrayBuffer()));
          out.push(rule.cssText.replace(/src\s*:[^;]+;/, `src: url(data:font/woff2;base64,${data}) format("woff2");`));
        } else if (rule instanceof CSSStyleRule && rule.cssRules.length && !rule.selectorText.includes('.katex')) {
          // A scope wrapper (Obsidian's .pluset-view): its nested rules, unscoped.
          await collect(rule.cssRules, base);
        } else if (rule.cssText.includes('.katex')) {
          out.push(rule.cssText);
        }
      }
    };
    for (const sheet of [...document.styleSheets]) {
      let rules: CSSRuleList;
      try {
        rules = sheet.cssRules;
      } catch {
        continue;
      }
      await collect(rules, sheet.href ?? document.baseURI);
    }
    return out.join('\n');
  })();
  katexCssPromise.catch(() => (katexCssPromise = null));
  return katexCssPromise;
}

export const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Opens the print dialog for `html` alone (choose "Save as PDF" as the destination). */
export async function printPdf(html: string) {
  const frame = h('iframe', { title: 'Cheat sheet print', 'aria-hidden': 'true' }) as HTMLIFrameElement;
  Object.assign(frame.style, { position: 'fixed', left: '-10000px', top: '0', width: '900px', height: '1200px', border: '0' });
  const loaded = new Promise<void>((resolve) => frame.addEventListener('load', () => resolve(), { once: true }));
  frame.srcdoc = html;
  document.body.append(frame);
  await loaded;
  const win = frame.contentWindow;
  if (!win) throw new Error('Couldn’t open the print view.');
  await win.document.fonts.ready;
  win.addEventListener('afterprint', () => setTimeout(() => frame.remove(), 500), { once: true });
  setTimeout(() => frame.isConnected && frame.remove(), 10 * 60_000);
  win.focus();
  win.print();
}
