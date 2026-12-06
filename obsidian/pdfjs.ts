// pdf.js in Obsidian (the plugin build uses this in place of src/core/pdfjs.ts): the copy Obsidian
// itself uses to show PDFs, with its worker already set up, so the plugin doesn't carry its own.

import { loadPdfJs } from 'obsidian';
import type { PdfJs } from '../src/core/pdfjs';

let loading: Promise<PdfJs> | null = null;

export function pdfjs(): Promise<PdfJs> {
  loading ??= loadPdfJs() as Promise<PdfJs>;
  return loading;
}
