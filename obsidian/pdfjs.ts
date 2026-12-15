// pdf.js in Obsidian (the plugin build uses this in place of src/core/pdfjs.ts): the copy Obsidian
// itself uses to show PDFs, with its worker already set up, so the plugin doesn't carry its own.

import { loadPdfJs } from 'obsidian';
// Types only: the build points '../src/core/pdfjs' at this file.
import type { PdfJs } from '../src/core/pdfjs';

let loading: Promise<PdfJs> | null = null;

export function pdfjs(): Promise<PdfJs> {
  loading ??= loadPdfJs() as Promise<PdfJs>;
  return loading;
}

/** Where Obsidian keeps what its pdf.js loads when a PDF needs it (as Obsidian's own PDF view uses them). */
export function pdfResources() {
  if (typeof location === 'undefined') return {};
  const base = `${location.origin}/lib/pdfjs/`;
  return { wasmUrl: `${base}wasm/`, cMapUrl: `${base}cmaps/`, cMapPacked: true, standardFontDataUrl: `${base}standard_fonts/`, iccUrl: `${base}iccs/` };
}
