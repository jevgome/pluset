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

export interface AskTurn {
  question: string;
  answer: string;
}

/** Page → service worker: a question about the selection. */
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
  page: { title: string; url: string };
}

export type AskResponse = { ok: true; answer: string; model: string } | { ok: false; error: string };

export type AskMessage = AskStart | AskCapture | AskQuestion;
