// Messages between the "Ask about a selection" overlay (zyBooks pages and the app)
// and the service worker, which takes the screenshot and asks the AI.

import type { Box } from './dom';

/** Service worker → page: start a selection (sent by the keyboard shortcut). */
export interface AskStart {
  type: 'pluset:ask:start';
  /** The tab it's meant for (extension pages receive every broadcast). */
  tabId?: number;
}

/** Page → service worker: screenshot this part of the visible tab. */
export interface AskCapture {
  type: 'pluset:ask:capture';
  box: Box;
  /** window.innerWidth, to map CSS pixels onto the screenshot's pixels. */
  viewportWidth: number;
}

export type CaptureResponse = { ok: true; image: string /* PNG data URL */ } | { ok: false; error: string };

/** Page → service worker: the keyboard shortcut Chrome has set for Ask ("" if none). */
export interface AskShortcut {
  type: 'pluset:ask:shortcut';
}

/** A file linked from the page (a HuskyCT attachment or an uploaded file). */
export interface PageFileLink {
  name: string;
  url: string;
}

/**
 * Page → service worker, when asking about the whole page: read the files attached to or
 * linked from it. `links` are the file links found on the page; the service worker adds
 * those HuskyCT lists for the page's content item.
 */
export interface AskFiles {
  type: 'pluset:ask:files';
  url: string;
  links: PageFileLink[];
}

/** A file's text, or why it couldn't be read. */
export interface PageFile {
  name: string;
  text: string;
  error?: string;
}

export type FilesResponse = { ok: true; files: PageFile[] } | { ok: false; error: string };

export interface AskTurn {
  question: string;
  answer: string;
}

/** Page → service worker, as the first message on an ASK_PORT connection: a question about the selection. */
export interface AskQuestion {
  type: 'pluset:ask:question';
  question: string;
  /** Earlier questions and answers about the same selection. */
  history: AskTurn[];
  /** Screenshot of the selection (PNG data URL), when it could be taken. */
  image: string | null;
  /** Text and formulas inside the selection. */
  text: string;
  /** Surrounding text on the page. */
  context: string;
  /** Image URLs inside the selection (used when there's no screenshot). */
  images: string[];
  /** Only the screenshot is sent: no text from the page or its files. */
  screenshotOnly?: boolean;
  /** Asked about the whole page rather than a selected part. */
  whole?: boolean;
  /** Files attached to or linked from the page, read for a whole-page question. */
  files?: PageFile[];
  page: { title: string; url: string };
}

/** Name of the connection (chrome.runtime.connect) a question is asked over; its answer streams back on it. */
export const ASK_PORT = 'pluset:ask';

/** Service worker → page, on the question's connection: the answer so far, then the end. Closing the connection cancels it. */
export type AskUpdate =
  | { type: 'text'; piece: string }
  | { type: 'done'; answer: string; model: string }
  | { type: 'error'; error: string };

export type AskMessage = AskStart | AskCapture | AskShortcut | AskFiles;
