// "Claude Code (your Claude plan)" provider: sends requests to the local Pluset
// helper (helper/server.mjs), which runs headless Claude Code with the user's own
// login. No API key or API billing; usage counts toward the plan's limits. Images
// and PDFs are passed through to Claude Code as content blocks.

import { DEFAULT_HELPER_URL } from './helperLink';
import { AiError, type AiErrorKind, type AiProvider, type ContentPart, type JsonRequest, type JsonResponse, type ModelInfo, type TextRequest, type TextResponse } from './provider';

export { DEFAULT_HELPER_URL };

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
    throw new AiError('network', 'Couldn’t reach the Pluset helper. Reload Pluset at chrome://extensions to start it again; if it was never set up, run "npm run helper:install" in the project folder once.');
  }
}

/** What the helper can do, from /health. */
export interface HelperHealth {
  /** Claude Code is installed (undefined from a helper older than this check). */
  claude?: boolean;
  /** LibreOffice is installed, for drawing PowerPoint slides. */
  convert?: boolean;
}

/** Checks that the helper is running and the token is right; says what it can do. */
export async function checkHelper(opts: ClaudeCodeOptions): Promise<HelperHealth> {
  const res = await call(opts, '/health');
  if (res.status === 401) throw new AiError('auth', 'The helper is running, but the token doesn’t match. Copy it again from the helper’s window, or clear the token field to use the helper Chrome starts.');
  if (!res.ok) throw new AiError('other', `The helper answered with HTTP ${res.status}.`);
  return (await res.json().catch(() => ({}))) as HelperHealth;
}

/** A request part as a Messages API content block (what Claude Code's stream-json input takes). */
function toBlock(p: ContentPart): Record<string, unknown> {
  if (p.type === 'text') return { type: 'text', text: p.text };
  return { type: p.type, source: { type: 'base64', media_type: p.mediaType, data: p.data } };
}

const featureChecked = new Map<string, Promise<void>>();

/**
 * Checks once per helper that it supports `feature` (images and PDFs need version 3, streamed
 * answers version 4); an older one would silently drop them or not know the request.
 */
function requireFeature(opts: ClaudeCodeOptions, feature: 'images' | 'stream', missing: string): Promise<void> {
  const key = `${opts.url}|${opts.token}|${feature}`;
  let check = featureChecked.get(key);
  if (!check) {
    check = (async () => {
      const res = await call(opts, '/health');
      const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (res.ok && !body[feature]) throw new AiError('other', `The Pluset helper is out of date and ${missing}. Reload Pluset at chrome://extensions to restart it (or restart "npm run helper").`);
    })();
    check.catch(() => featureChecked.delete(key));
    featureChecked.set(key, check);
  }
  return check;
}

const requireMediaSupport = (opts: ClaudeCodeOptions) => requireFeature(opts, 'images', 'can’t pass images or PDFs to Claude Code');

/** The text-only prompt, and (with images or PDFs) the content blocks, for a request. */
async function promptAndContent(opts: ClaudeCodeOptions, parts: ContentPart[]) {
  const prompt = parts.flatMap((p) => (p.type === 'text' ? [p.text] : [])).join('\n\n');
  const hasMedia = parts.some((p) => p.type !== 'text');
  if (hasMedia) await requireMediaSupport(opts);
  return { prompt, content: hasMedia ? parts.map(toBlock) : undefined };
}

async function failure(res: Response): Promise<AiError> {
  const body = (await res.json().catch(() => ({}))) as { error?: string; kind?: string };
  if (res.status === 401) return new AiError('auth', 'The Pluset helper rejected the token. Copy it again from the helper’s window into AI settings, or clear it to use the helper Chrome starts.');
  return new AiError(KINDS[body.kind ?? ''] ?? 'other', body.error ?? `The helper answered with HTTP ${res.status}.`);
}

/** `where`: the helper's address and token, or how to find them when a request is made. */
export function claudeCodeProvider(where: ClaudeCodeOptions | (() => Promise<ClaudeCodeOptions>)): AiProvider {
  const access = typeof where === 'function' ? where : async () => where;
  return {
    id: 'claude-code',
    label: 'Claude Code (your Claude plan)',
    models: CLAUDE_CODE_MODELS,
    async requestJson(req: JsonRequest): Promise<JsonResponse> {
      // Text-only requests go as one prompt. With images or PDFs, the blocks go too (the helper passes
      // them to Claude Code as a stream-json message); `prompt` stays as the text-only fallback.
      const opts = await access();
      const { prompt, content } = await promptAndContent(opts, req.content);
      const res = await call(opts, '/v1/json', {
        method: 'POST',
        body: JSON.stringify({ model: req.model, system: req.system, schema: req.schema, effort: req.effort, prompt, content }),
        signal: req.signal,
      });
      if (!res.ok) throw await failure(res);
      const body = (await res.json().catch(() => ({}))) as Partial<JsonResponse>;
      return { data: body.data, model: body.model || req.model, usage: body.usage! };
    },

    async streamText(req: TextRequest): Promise<TextResponse> {
      const opts = await access();
      await requireFeature(opts, 'stream', 'can’t stream answers');
      const { prompt, content } = await promptAndContent(opts, req.content);
      const res = await call(opts, '/v1/text', {
        method: 'POST',
        body: JSON.stringify({ model: req.model, system: req.system, effort: req.effort, prompt, content }),
        signal: req.signal,
      });
      if (!res.ok || !res.body) throw await failure(res);
      // Newline-delimited JSON: {"text"} pieces, then {"done", text, model, usage} or {"error", kind}.
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffered = '';
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buffered += value;
          const lines = buffered.split('\n');
          buffered = lines.pop() ?? '';
          for (const line of lines) {
            if (!line.trim()) continue;
            const m = JSON.parse(line) as { text?: string; done?: boolean; model?: string; usage?: TextResponse['usage']; error?: string; kind?: string };
            if (m.error) throw new AiError(KINDS[m.kind ?? ''] ?? 'other', m.error);
            if (m.done) return { text: m.text ?? '', model: m.model || req.model, usage: m.usage! };
            if (typeof m.text === 'string') req.onText(m.text);
          }
        }
      } catch (e) {
        if (e instanceof AiError) throw e;
        if (e instanceof DOMException && e.name === 'AbortError') throw new AiError('cancelled', 'Cancelled.');
        throw new AiError('network', 'The connection to the Pluset helper broke off. Try again.');
      }
      throw new AiError('network', 'The Pluset helper stopped before the answer finished. Try again.');
    },
  };
}
