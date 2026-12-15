// Pluset helper: lets the extension use Claude Code (and your Claude plan) instead of an API key.
//
//   npm run helper            start it (keep the terminal open)
//   npm run helper:install    or run it in the background from Windows login (WSL)
//
// It listens only on this computer (127.0.0.1) and only accepts requests carrying the token
// it prints at startup, which you paste into Pluset's AI settings once. Requests from web
// pages are refused. Claude Code runs with no tools, so it can only return text.

import { randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ALLOWED_EFFORT, ALLOWED_MODELS, ClaudeError, locateClaude, runClaude } from './claude.mjs';
import { convertToPdf, findSoffice, prepareFonts } from './convert.mjs';
import { onenote as onenoteBridge } from './onenote.mjs';
import { loadVaultConfig, setVault, vaultFiles } from './vault.mjs';

export const VERSION = 10;
/** Most Claude Code runs at once; the extension's "Sections at once" setting picks how many it sends. */
export const MAX_PARALLEL = 3;
const MAX_BODY = 48 * 1024 * 1024; // room for images and PDFs

export function loadOrCreateToken(file) {
  try {
    const t = readFileSync(file, 'utf8').trim();
    if (t.length >= 32) return t;
  } catch {
    /* create below */
  }
  const token = randomBytes(24).toString('base64url');
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${token}\n`, { mode: 0o600 });
  return token;
}

function tokenMatches(header, token) {
  const given = Buffer.from(String(header ?? '').replace(/^Bearer\s+/i, ''));
  const want = Buffer.from(token);
  return given.length === want.length && timingSafeEqual(given, want);
}

const send = (res, status, body) => {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
};

async function readBody(req) {
  let size = 0;
  const chunks = [];
  for await (const c of req) {
    size += c.length;
    if (size > MAX_BODY) throw new ClaudeError('too_large', 'Request too large.');
    chunks.push(c);
  }
  return Buffer.concat(chunks);
}

const readJson = async (req) => JSON.parse((await readBody(req)).toString('utf8'));

const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

/**
 * Content blocks the extension may send: text, and base64 images and PDFs. Anything
 * else (URLs, tool blocks, extra fields) is refused, so only data reaches Claude Code.
 * Returns the cleaned blocks, or null if invalid.
 */
export function validContent(content) {
  if (!Array.isArray(content) || content.length > 200) return null;
  const out = [];
  for (const b of content) {
    if (b?.type === 'text' && typeof b.text === 'string') out.push({ type: 'text', text: b.text });
    else if ((b?.type === 'image' || b?.type === 'document') && b.source?.type === 'base64' && typeof b.source.data === 'string' && BASE64.test(b.source.data)) {
      const mediaType = b.source.media_type;
      if (b.type === 'image' ? !IMAGE_TYPES.has(mediaType) : mediaType !== 'application/pdf') return null;
      out.push({ type: b.type, source: { type: 'base64', media_type: mediaType, data: b.source.data } });
    } else return null;
  }
  return out;
}

/**
 * Creates the HTTP server. `run`, `convert` and `soffice` (the LibreOffice command, found
 * on first use) are injectable for tests.
 */
export function createHelper({
  token,
  run = runClaude,
  convert = convertToPdf,
  soffice = null,
  fonts = prepareFonts,
  hasClaude = () => locateClaude() !== null,
  log = () => {},
  maxParallel = MAX_PARALLEL,
  vaultConfigFile = join(homedir(), '.config', 'pluset', 'vault.json'),
  vaultOptions = undefined,
  onenote = onenoteBridge(),
}) {
  // Pluset's data folder in the Obsidian vault (helper/vault.mjs), once its path is set.
  let vault = null;
  let vaultAt = null;
  const files = () => {
    const config = loadVaultConfig(vaultConfigFile);
    if (!config) return null;
    if (config.local !== vaultAt) {
      vaultAt = config.local;
      vault = vaultFiles(config.local);
    }
    return vault;
  };

  // Windows' fonts for the slides, set up on the first conversion (and reused after).
  let fontEnv = null;
  // One LibreOffice profile for every conversion (they run one at a time).
  const officeProfile = join(homedir(), '.cache', 'pluset', 'libreoffice');
  let office = soffice ? Promise.resolve(soffice) : null;
  const findOffice = async () => {
    office ??= findSoffice();
    const bin = await office;
    if (!bin) office = null; // look again next time, in case it was installed meanwhile
    return bin;
  };
  // One LibreOffice conversion at a time (each is heavy, and slides sync one by one anyway).
  let converting = Promise.resolve();
  // One OneNote run at a time (the app answers one request at a time anyway).
  let onenoteQueue = Promise.resolve();

  // Up to `maxParallel` Claude Code runs at a time; the rest wait their turn.
  let active = 0;
  const waiting = [];
  const acquire = () => (active < maxParallel ? (active++, Promise.resolve()) : new Promise((r) => waiting.push(r)));
  const release = () => {
    const next = waiting.shift();
    if (next) next();
    else active--;
  };

  async function vaultRoute(req, res, url) {
    if (url.pathname === '/v1/vault') {
      if (req.method === 'GET') return send(res, 200, { path: loadVaultConfig(vaultConfigFile)?.path ?? null });
      if (req.method !== 'POST') return send(res, 405, { error: 'Use GET or POST.' });
      const body = await readJson(req).catch(() => null);
      const config = await setVault(vaultConfigFile, body?.path, vaultOptions);
      log(`Vault set to ${config.path}`);
      return send(res, 200, { path: config.path });
    }
    const [, , op, ...segments] = url.pathname.split('/');
    let rel;
    try {
      rel = segments.filter((s, i) => s || i < segments.length - 1).map(decodeURIComponent).join('/');
    } catch {
      return send(res, 400, { error: 'Badly encoded path.' });
    }
    const store = files();
    if (!store) return send(res, 409, { error: 'Pluset doesn’t know where your Obsidian vault is yet. Set it in Pluset’s settings.', kind: 'no_vault' });

    if (op === 'list' && req.method === 'GET') return send(res, 200, { entries: await store.list(rel) });
    if (op === 'json-dir' && req.method === 'GET') return send(res, 200, { entries: await store.readJsonDir(rel) });
    if (op !== 'files') return send(res, 405, { error: 'Not allowed.' });
    if (req.method === 'GET') {
      const bytes = await store.read(rel);
      if (!bytes) return send(res, 404, { error: 'No such file.', kind: 'missing' });
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'cache-control': 'no-store' });
      return res.end(bytes);
    }
    if (req.method === 'PUT') {
      let bytes;
      try {
        bytes = await readBody(req);
      } catch (e) {
        return send(res, 413, { error: e.message });
      }
      await store.write(rel, bytes);
      return send(res, 200, { ok: true });
    }
    if (req.method === 'DELETE') {
      await store.remove(rel);
      return send(res, 200, { ok: true });
    }
    return send(res, 405, { error: 'Use GET, PUT or DELETE.' });
  }

  return createServer(async (req, res) => {
    // Only the extension may call us: browsers attach an Origin to cross-site requests,
    // and web pages can't be allowed to trigger runs on your plan.
    const origin = req.headers.origin;
    if (origin && !origin.startsWith('chrome-extension://')) return send(res, 403, { error: 'Requests from web pages are not allowed.' });
    if (!tokenMatches(req.headers.authorization, token)) return send(res, 401, { error: 'Missing or wrong helper token.' });

    const url = new URL(req.url ?? '/', 'http://localhost');
    if (req.method === 'GET' && url.pathname === '/health') {
      // fonts: slides are drawn with the Windows fonts they use, when there are any (2: since version 7,
      // when that was made reliable; version 6 reported true).
      // claude: whether Claude Code is installed (looked for each time, in case it was installed meanwhile).
      // vault: the data folder can be read and written (/v1/vault, /v1/files, /v1/list, /v1/json-dir).
      // onenote: the OneNote app can be reached (/v1/onenote/list, /v1/onenote/export): on Windows, or WSL on it.
      return send(res, 200, { ok: true, version: VERSION, maxParallel, images: true, stream: true, convert: !!(await findOffice()), fonts: 2, claude: hasClaude(), vault: true, onenote: onenote.available() });
    }
    // /v1/onenote/list: the notebooks open in OneNote, down to their pages. /v1/onenote/export: one
    // page ({"id"}) as a PDF, drawn by OneNote. One OneNote run at a time.
    if (req.method === 'POST' && (url.pathname === '/v1/onenote/list' || url.pathname === '/v1/onenote/export')) {
      const body = await readJson(req).catch(() => ({}));
      const exporting = url.pathname === '/v1/onenote/export';
      if (exporting && (typeof body?.id !== 'string' || !body.id)) return send(res, 400, { error: 'Expected the page’s id.' });
      const controller = new AbortController();
      res.on('close', () => {
        if (!res.writableEnded) controller.abort();
      });
      const job = onenoteQueue.then(() => (exporting ? onenote.exportPage(body.id, controller.signal) : onenote.list(controller.signal)));
      onenoteQueue = job.catch(() => {});
      try {
        const answer = await job;
        if (!exporting) return send(res, 200, { items: answer });
        log(`✓ OneNote page exported, ${Math.round(answer.length / 1024)} KB`);
        res.writeHead(200, { 'content-type': 'application/pdf', 'cache-control': 'no-store' });
        return res.end(answer);
      } catch (e) {
        if (e?.kind !== 'cancelled') log(`✗ OneNote: ${e?.message ?? e}`);
        if (!res.writableEnded) send(res, e?.kind === 'cancelled' ? 499 : 502, { error: e?.message ?? String(e), kind: e?.kind ?? 'failed' });
        return;
      }
    }
    if (url.pathname === '/v1/vault' || /^\/v1\/(files|list|json-dir)(\/|$)/.test(url.pathname)) {
      try {
        return await vaultRoute(req, res, url);
      } catch (e) {
        if (!res.headersSent) send(res, e?.status ?? 500, { error: e?.status ? e.message : `Couldn’t use the vault folder: ${e?.message ?? e}` });
        return;
      }
    }
    // /v1/convert: a PowerPoint file (raw bytes) in, the same slides as a PDF out.
    if (req.method === 'POST' && url.pathname === '/v1/convert') {
      const bin = await findOffice();
      if (!bin) return send(res, 503, { error: 'LibreOffice isn’t installed where the helper runs.', kind: 'not_installed' });
      let bytes;
      try {
        bytes = await readBody(req);
      } catch (e) {
        return send(res, 413, { error: e.message });
      }
      // A .pptx is a zip file: refuse anything else.
      if (bytes.length < 4 || bytes.readUInt32LE(0) !== 0x04034b50) return send(res, 400, { error: 'Expected a PowerPoint (.pptx) file.' });
      const controller = new AbortController();
      res.on('close', () => {
        if (!res.writableEnded) controller.abort();
      });
      const job = converting.then(async () => {
        if (controller.signal.aborted) throw new ClaudeError('cancelled', 'Cancelled.');
        log(`→ slides to PDF, ${Math.round(bytes.length / 1024)} KB`);
        const started = Date.now();
        fontEnv ??= fonts({ log }).catch(() => ({}));
        const env = await fontEnv;
        const pdf = await convert({ bin, bytes, env: Object.keys(env).length ? env : undefined, profile: officeProfile, signal: controller.signal });
        log(`✓ converted in ${Math.round((Date.now() - started) / 1000)} s`);
        return pdf;
      });
      converting = job.catch(() => {});
      try {
        const pdf = await job;
        res.writeHead(200, { 'content-type': 'application/pdf', 'cache-control': 'no-store' });
        return res.end(pdf);
      } catch (e) {
        log(`✗ ${e.message}`);
        if (!res.writableEnded) send(res, e.kind === 'cancelled' ? 499 : 502, { error: e.message, kind: e.kind ?? 'other' });
        return;
      }
    }
    // /v1/json: one structured JSON answer. /v1/text: a plain-text answer streamed as
    // newline-delimited JSON ({"text"} pieces as they are written, then {"done"} or {"error"}).
    const textMode = url.pathname === '/v1/text';
    if (req.method !== 'POST' || (url.pathname !== '/v1/json' && !textMode)) return send(res, 404, { error: 'Not found.' });

    let body;
    try {
      body = await readJson(req);
    } catch (e) {
      return send(res, 400, { error: e instanceof ClaudeError ? e.message : 'Invalid JSON body.' });
    }
    const { model, system, schema, effort, prompt } = body ?? {};
    const content = body?.content === undefined ? undefined : validContent(body.content);
    if (content === null) return send(res, 400, { error: 'Invalid content blocks.' });
    if (!ALLOWED_MODELS.has(model)) return send(res, 400, { error: `Unsupported model "${model}".` });
    if (effort !== undefined && !ALLOWED_EFFORT.has(effort)) return send(res, 400, { error: `Unsupported effort "${effort}".` });
    if (typeof system !== 'string' || typeof prompt !== 'string' || (!textMode && (!schema || typeof schema !== 'object'))) {
      return send(res, 400, { error: textMode ? 'Expected model, system and prompt.' : 'Expected model, system, prompt and schema.' });
    }
    const line = (obj) => res.write(`${JSON.stringify(obj)}\n`);

    // Stop the run if the extension cancels or closes the connection.
    const controller = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) controller.abort();
    });

    const job = (async () => {
      await acquire();
      try {
        if (controller.signal.aborted) throw new ClaudeError('cancelled', 'Cancelled.');
        const media = content ? content.filter((b) => b.type !== 'text').length : 0;
        log(`→ ${model}${effort ? ` (${effort})` : ''}, ${Math.round(prompt.length / 1000)}k chars${media ? `, ${media} image${media === 1 ? '' : 's'}/PDF${media === 1 ? '' : 's'}` : ''}`);
        const started = Date.now();
        if (textMode) {
          res.writeHead(200, { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store' });
          res.flushHeaders();
        }
        const result = textMode
          ? await run({ model, system, effort, prompt, content, onText: (text) => line({ text }), signal: controller.signal })
          : await run({ model, system, schema, effort, prompt, content, signal: controller.signal });
        log(`✓ done in ${Math.round((Date.now() - started) / 1000)} s`);
        return result;
      } finally {
        release();
      }
    })();

    try {
      const result = await job;
      if (!textMode) send(res, 200, result);
      else if (!res.writableEnded) res.end(`${JSON.stringify({ done: true, text: result.data, model: result.model, usage: result.usage })}\n`);
    } catch (e) {
      const kind = typeof e?.kind === 'string' ? e.kind : 'other';
      log(`✗ ${e.message}`);
      if (res.writableEnded) return;
      if (res.headersSent) res.end(`${JSON.stringify({ error: e.message, kind })}\n`);
      else send(res, kind === 'rate_limit' ? 429 : kind === 'cancelled' ? 499 : 502, { error: e.message, kind });
    }
  });
}

// Started directly: `node helper/server.mjs`
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const port = Number(process.env.PLUSET_HELPER_PORT || 48230);
  const tokenFile = join(homedir(), '.config', 'pluset', 'helper-token');
  const token = loadOrCreateToken(tokenFile);
  const server = createHelper({ token, log: (m) => console.log(`[${new Date().toLocaleTimeString()}] ${m}`) });
  server.listen(port, '127.0.0.1', () => {
    console.log(`Pluset helper running at http://localhost:${port}`);
    console.log(`\nIn Pluset → AI settings, choose "Claude Code (your Claude plan)" and paste this token:\n\n  ${token}\n`);
    console.log(`(Saved in ${tokenFile}. Keep this window open while generating. Ctrl+C to stop.)`);
    void findSoffice().then((bin) =>
      console.log(
        bin
          ? '\nLibreOffice found: PowerPoint slides are shown as slides.'
          : '\nLibreOffice not found: PowerPoint slides are imported as text. To show them as slides, install it:\n  sudo apt install libreoffice-impress fonts-crosextra-carlito fonts-crosextra-caladea',
      ),
    );
  });
  server.on('error', (e) => {
    console.error(e.code === 'EADDRINUSE' ? `Port ${port} is in use. Is the helper already running (maybe in the background: "npm run helper:status")?` : e.message);
    process.exit(1);
  });
}
