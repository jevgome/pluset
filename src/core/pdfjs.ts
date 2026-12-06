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
