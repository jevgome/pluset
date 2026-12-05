// Runs one headless Claude Code request (`claude -p`) that returns JSON matching a
// schema. Uses whatever login Claude Code has (e.g. a Pro subscription).

import { spawn } from 'node:child_process';
import { accessSync, constants, mkdtempSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';

const exists = (path) => {
  try {
    accessSync(path, constants.F_OK);
    return true;
  } catch {
    return false;
  }
};

const runnable = (path) => {
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
};

/**
 * The Claude Code command: `claude` if it's on the PATH, else where its installer puts it.
 * Started by Chrome or at login, the helper doesn't get the PATH a terminal has, which
 * usually adds ~/.local/bin. Returns [command, ...arguments before Claude Code's own], or
 * null if it isn't installed.
 */
export function locateClaude(env = process.env, home = homedir(), platform = process.platform) {
  const dirs = (env.PATH ?? env.Path ?? '').split(delimiter).filter(Boolean);
  if (platform === 'win32') {
    // The native installer's claude.exe can be started directly.
    const exes = [...dirs.map((d) => join(d, 'claude.exe')), join(home, '.local', 'bin', 'claude.exe')];
    const exe = exes.find(exists);
    if (exe) return [exe];
    // npm's claude.cmd can't be started without a shell (which would mangle the prompt): run its script with Node.
    const npmDirs = [...dirs, env.APPDATA && join(env.APPDATA, 'npm')].filter(Boolean);
    for (const d of npmDirs) {
      const cli = join(d, 'node_modules', '@anthropic-ai', 'claude-code', 'cli.js');
      if (exists(join(d, 'claude.cmd')) && exists(cli)) return [process.execPath, cli];
    }
    return null;
  }
  if (dirs.some((dir) => runnable(join(dir, 'claude')))) return ['claude'];
  const places = [join(home, '.local', 'bin', 'claude'), join(home, '.claude', 'local', 'claude'), '/usr/local/bin/claude', '/opt/homebrew/bin/claude'];
  const found = places.find(runnable);
  return found ? [found] : null;
}

/** The Claude Code command to run (the plain name if it can't be found, so the error says what's missing). */
export function findClaude(env = process.env, home = homedir(), platform = process.platform) {
  return locateClaude(env, home, platform) ?? [platform === 'win32' ? 'claude.exe' : 'claude'];
}

export const ALLOWED_MODELS = new Set(['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5']);
export const ALLOWED_EFFORT = new Set(['low', 'medium', 'high']);

/**
 * Command-line arguments for a tool-less, settings-isolated run. With `schema` the answer is
 * structured JSON; without, plain text. `partial` streams the text as it is written.
 */
export function buildArgs({ model, system, schema, effort, stream = false, partial = false }) {
  const args = [
    '-p',
    // With images or PDFs the prompt goes in as one stream-json message (API content blocks).
    ...(stream ? ['--input-format', 'stream-json'] : []),
    ...(stream || partial ? ['--output-format', 'stream-json', '--verbose'] : ['--output-format', 'json']),
    ...(partial ? ['--include-partial-messages'] : []),
    ...(schema ? ['--json-schema', JSON.stringify(schema)] : []),
    // No tools at all: it can only write text, never read files or run commands.
    '--tools', '',
    '--system-prompt', system,
    '--model', model,
    '--no-session-persistence',
    '--strict-mcp-config',
  ];
  if (effort) args.push('--effort', effort);
  return args;
}

export class ClaudeError extends Error {
  constructor(kind, message) {
    super(message);
    this.kind = kind;
  }
}

/** The final "result" message of `--output-format stream-json` output (one JSON object per line). */
export function streamResult(stdout) {
  const lines = stdout.split('\n').filter((l) => l.trim());
  for (let i = lines.length - 1; i >= 0; i--) {
    try {
      const m = JSON.parse(lines[i]);
      if (m?.type === 'result') return JSON.stringify(m);
    } catch {
      /* not JSON */
    }
  }
  return stdout;
}

/** Content blocks (text, base64 images and PDFs, as in the Messages API) as one stream-json user message. */
export function streamInput(content) {
  return `${JSON.stringify({ type: 'user', message: { role: 'user', content } })}\n`;
}

/** The text of a streamed text delta line (`--include-partial-messages`), or null for any other line. */
export function textDelta(line) {
  let m;
  try {
    m = JSON.parse(line);
  } catch {
    return null;
  }
  const d = m?.type === 'stream_event' && m.event?.type === 'content_block_delta' ? m.event.delta : null;
  return d?.type === 'text_delta' && typeof d.text === 'string' ? d.text : null;
}

/**
 * Interprets `claude -p --output-format json` output (or a stream's result message).
 * `text`: the answer is plain text (no schema), returned as `data`.
 */
export function parseResult(stdout, { text = false } = {}) {
  let out;
  try {
    out = JSON.parse(stdout);
  } catch {
    throw new ClaudeError('bad_output', `Claude Code returned unexpected output: ${stdout.slice(0, 300)}`);
  }
  if (out.is_error || out.subtype !== 'success') {
    const msg = String(out.result || out.subtype || 'unknown error');
    const kind = /limit|quota|usage/i.test(msg) ? 'rate_limit' : /log ?in|auth|credential/i.test(msg) ? 'auth' : 'other';
    throw new ClaudeError(kind, `Claude Code: ${msg}`);
  }
  let data = text ? String(out.result ?? '') : out.structured_output;
  if (data === undefined) {
    try {
      data = JSON.parse(out.result);
    } catch {
      throw new ClaudeError('bad_output', 'Claude Code did not return structured JSON.');
    }
  }
  const u = out.usage ?? {};
  return {
    data,
    model: Object.keys(out.modelUsage ?? {})[0] ?? '',
    usage: {
      inputTokens: u.input_tokens ?? 0,
      outputTokens: u.output_tokens ?? 0,
      cacheReadTokens: u.cache_read_input_tokens ?? 0,
      cacheWriteTokens: u.cache_creation_input_tokens ?? 0,
    },
  };
}

/**
 * Runs Claude Code with `prompt` on stdin, or with `content` blocks (text, images, PDFs)
 * as a stream-json message. `signal` aborts (kills) the run.
 * Without `schema` the answer is plain text; `onText` then receives it piece by piece as it is written.
 * Runs in an empty temporary directory so no project files or instructions are picked up.
 */
export function runClaude({ bin, model, system, schema, effort, prompt, content, onText, signal, timeoutMs = 10 * 60_000 }) {
  return new Promise((resolve, reject) => {
    const cwd = mkdtempSync(join(tmpdir(), 'pluset-'));
    const stream = Array.isArray(content) && content.length > 0;
    const partial = !schema && typeof onText === 'function';
    const [command, ...pre] = bin ? [bin] : findClaude();
    const child = spawn(command, [...pre, ...buildArgs({ model, system, schema, effort, stream, partial })], { cwd, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    let stdout = '';
    let pending = '';
    if (partial) {
      child.stdout.on('data', (d) => {
        pending += d;
        const lines = pending.split('\n');
        pending = lines.pop() ?? '';
        for (const line of lines) {
          const t = textDelta(line);
          if (t) onText(t);
        }
      });
    }
    let stderr = '';
    let settled = false;
    const finish = (fn) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      rmSync(cwd, { recursive: true, force: true });
      fn();
    };
    const onAbort = () => {
      child.kill('SIGTERM');
      finish(() => reject(new ClaudeError('cancelled', 'Cancelled.')));
    };
    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      finish(() => reject(new ClaudeError('timeout', `Claude Code took longer than ${Math.round(timeoutMs / 60000)} minutes.`)));
    }, timeoutMs);
    signal?.addEventListener('abort', onAbort);

    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('error', (e) =>
      finish(() =>
        reject(new ClaudeError('not_found', e.code === 'ENOENT' ? `Couldn't find the "${command}" command. Is Claude Code installed?` : e.message)),
      ),
    );
    child.on('close', (code) =>
      finish(() => {
        try {
          resolve(parseResult(stream || partial ? streamResult(stdout) : stdout, { text: !schema }));
        } catch (e) {
          if (code !== 0 && !stdout.trim()) reject(new ClaudeError('other', `Claude Code exited with code ${code}: ${stderr.trim().slice(0, 400)}`));
          else reject(e);
        }
      }),
    );
    child.stdin.end(stream ? streamInput(content) : prompt);
  });
}
