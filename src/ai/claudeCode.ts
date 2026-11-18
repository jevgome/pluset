// "Claude Code (your Claude plan)" provider: sends requests to the local Pluset
// helper (helper/server.mjs), which runs headless Claude Code with the user's own
// login. No API key or API billing; usage counts toward the plan's limits. Images
// and PDFs are passed through to Claude Code as content blocks.

import { AiError, type AiErrorKind, type AiProvider, type ContentPart, type JsonRequest, type JsonResponse, type ModelInfo } from './provider';

export const DEFAULT_HELPER_URL = 'http://localhost:48230';

export const CLAUDE_CODE_MODELS: ModelInfo[] = [
  { id: 'claude-opus-5-5', label: 'Claude Opus 5.5 (best quality)', price: null, vision: true },
  { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5 (uses less of your limits)', price: null, vision: true },
  { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5 (lightest)', price: null, vision: true },
];

export interface ClaudeCodeOptions {
  url: string;
  token: string;
}

const KINDS: Record<string, AiErrorKind> = { rate_limit: 'rate_limit', auth: 'auth', cancelled: 'cancelled', bad_output: 'bad_output' };

async function call(opts: ClaudeCodeOptions, path: string, init: RequestInit = {}): Promise<Response> {
  try {
    return await fetch(`${opts.url.replace(/\/+$/, '')}${path}`, {
      ...init,
      headers: { ...(init.headers ?? {}), authorization: `Bearer ${opts.token}`, 'content-type': 'application/json' },
    });
  } catch (e) {
    if (e instanceof DOMException && e.name === 'AbortError') throw new AiError('cancelled', 'Cancelled.');
    throw new AiError('network', 'Couldn’t reach the Pluset helper. Start it with "npm run helper" in the project folder.');
  }
}

/** Checks that the helper is running and the token is right. */
export async function checkHelper(opts: ClaudeCodeOptions): Promise<void> {
  const res = await call(opts, '/health');
  if (res.status === 401) throw new AiError('auth', 'The helper is running, but the token doesn’t match. Copy it again from the helper’s window.');
  if (!res.ok) throw new AiError('other', `The helper answered with HTTP ${res.status}.`);
}

/** A request part as a Messages API content block (what Claude Code's stream-json input takes). */
function toBlock(p: ContentPart): Record<string, unknown> {
  if (p.type === 'text') return { type: 'text', text: p.text };
  return { type: p.type, source: { type: 'base64', media_type: p.mediaType, data: p.data } };
}

const mediaChecked = new Map<string, Promise<void>>();

/** Images and PDFs need helper version 3 or later; an older one would silently drop them. */
function requireMediaSupport(opts: ClaudeCodeOptions): Promise<void> {
  const key = `${opts.url}|${opts.token}`;
  let check = mediaChecked.get(key);
  if (!check) {
    check = (async () => {
      const res = await call(opts, '/health');
      const body = (await res.json().catch(() => ({}))) as { images?: boolean };
      if (res.ok && !body.images) {
        throw new AiError('other', 'The Pluset helper is out of date and can’t pass images or PDFs to Claude Code. Stop it and run "npm run helper" again.');
      }
    })();
    check.catch(() => mediaChecked.delete(key));
    mediaChecked.set(key, check);
  }
  return check;
}

export function claudeCodeProvider(opts: ClaudeCodeOptions): AiProvider {
  return {
    id: 'claude-code',
    label: 'Claude Code (your Claude plan)',
    models: CLAUDE_CODE_MODELS,
    async requestJson(req: JsonRequest): Promise<JsonResponse> {
      // Text-only requests go as one prompt. With images or PDFs, the blocks go too (the helper passes
      // them to Claude Code as a stream-json message); `prompt` stays as the text-only fallback.
      const prompt = req.content.flatMap((p) => (p.type === 'text' ? [p.text] : [])).join('\n\n');
      const hasMedia = req.content.some((p) => p.type !== 'text');
      if (hasMedia) await requireMediaSupport(opts);
      const content = hasMedia ? req.content.map(toBlock) : undefined;
      const res = await call(opts, '/v1/json', {
        method: 'POST',
        body: JSON.stringify({ model: req.model, system: req.system, schema: req.schema, effort: req.effort, prompt, content }),
        signal: req.signal,
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string; kind?: string } & Partial<JsonResponse>;
      if (res.status === 401) throw new AiError('auth', 'The Pluset helper rejected the token. Copy it again from the helper’s window into AI settings.');
      if (!res.ok) throw new AiError(KINDS[body.kind ?? ''] ?? 'other', body.error ?? `The helper answered with HTTP ${res.status}.`);
      return { data: body.data, model: body.model || req.model, usage: body.usage! };
    },
  };
}
