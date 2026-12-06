// Starts the offscreen document (offscreen.html) for the service worker, which can't run
// workers or pdf.js itself. One document serves every caller.

let opening: Promise<void> | null = null;

export function ensureOffscreen(): Promise<void> {
  opening ??= (async () => {
    if (await chrome.offscreen.hasDocument()) return;
    await chrome.offscreen.createDocument({
      url: 'offscreen.html',
      reasons: [chrome.offscreen.Reason.WORKERS],
      justification: 'Runs the book’s Python code for challenge activities, reads PDFs attached to course pages, and imports new course slides, in workers.',
    });
  })().catch((e: unknown) => {
    opening = null;
    throw e;
  });
  return opening;
}
