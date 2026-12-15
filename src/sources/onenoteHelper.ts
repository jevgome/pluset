// OneNote in the browser extension: the Pluset helper reaches the OneNote app (helper/onenote.mjs,
// the same PowerShell bridge Obsidian uses on Windows), so the extension can set up and sync
// OneNote sections too.

import { HELPER_RESTART, HELPER_UNREACHABLE, helperFetch } from '../ai/helperLink';
import { converterAccess } from './converterAccess';
import { OneNoteError, type OneNoteBridge, type OneNoteItem } from './onenote';

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** The helper's answer, or a OneNoteError saying what to do. */
async function ask(path: string, body: unknown, signal?: AbortSignal): Promise<Response> {
  let access;
  try {
    access = await converterAccess();
  } catch (e) {
    throw new OneNoteError(message(e));
  }
  if (!access) throw new OneNoteError(HELPER_UNREACHABLE);
  let res: Response;
  try {
    res = await helperFetch(`${access.url}${path}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${access.token}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal,
    });
  } catch (e) {
    if (signal?.aborted) throw e;
    throw new OneNoteError(HELPER_UNREACHABLE);
  }
  if (res.ok) return res;
  // A helper from before OneNote (version 10) doesn't know these routes.
  if (res.status === 404) throw new OneNoteError(`The Pluset helper is out of date and can’t reach OneNote: ${HELPER_RESTART}.`);
  const answer = (await res.json().catch(() => ({}))) as { error?: string };
  throw new OneNoteError(answer.error ?? `The Pluset helper answered with HTTP ${res.status}.`);
}

/** OneNote through the helper. */
export function helperOneNoteBridge(): OneNoteBridge {
  return {
    async list(signal) {
      const res = await ask('/v1/onenote/list', {}, signal);
      return ((await res.json()) as { items: OneNoteItem[] }).items;
    },
    async exportPage(id, signal) {
      const res = await ask('/v1/onenote/export', { id }, signal);
      return new Uint8Array(await res.arrayBuffer());
    },
  };
}
