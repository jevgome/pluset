// pdf.js, ready to use (its worker set up). The Obsidian plugin's build swaps in
// obsidian/pdfjs.ts, which uses the pdf.js Obsidian already has.

export type PdfJs = typeof import('pdfjs-dist');

let loading: Promise<PdfJs> | null = null;

export function pdfjs(): Promise<PdfJs> {
  loading ??= (async () => {
    const lib = await import('pdfjs-dist');
    lib.GlobalWorkerOptions.workerSrc = (await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default;
    return lib;
  })();
  return loading;
}

/**
 * Where pdf.js finds what it loads when a PDF needs it (see vite.config.ts): the decoders for
 * scanned pages (JBIG2, JPEG 2000), colour profiles, and fonts and character maps a PDF doesn't
 * embed. Absolute, since pdf.js fetches them from its worker. (Obsidian: obsidian/pdfjs.ts.)
 */
export function pdfResources() {
  if (typeof location === 'undefined') return {};
  const base = `${location.origin}/pdfjs/`;
  return { wasmUrl: `${base}wasm/`, cMapUrl: `${base}cmaps/`, cMapPacked: true, standardFontDataUrl: `${base}standard_fonts/`, iccUrl: `${base}iccs/` };
}
