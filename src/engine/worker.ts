// Web worker that owns the Python runtime. Keeping it off the main thread keeps
// the page responsive, and lets the client kill runaway code by terminating us.

import { loadPyodide } from 'pyodide';
import { createLevelRunner, type LevelRunner, type MatchRequest, type MatchResult, type RunResult } from './runtime';

/**
 * Pyodide's runtime files, for a host that can't serve them at a URL (the Obsidian plugin reads
 * them from its folder). Without them the worker loads them from /pyodide/ (the extension).
 */
export interface PyodideFiles {
  /** pyodide.asm.mjs */
  asm: ArrayBuffer;
  /** pyodide.asm.wasm */
  wasm: ArrayBuffer;
  /** python_stdlib.zip */
  stdlib: ArrayBuffer;
  /** pyodide-lock.json */
  lock: string;
}

export type WorkerRequest =
  | { type: 'init'; files?: PyodideFiles }
  | { type: 'run'; id: number; sharedCode: string; levelCode: string; seed: number }
  | { type: 'match'; id: number; request: MatchRequest };

export type WorkerMessage =
  | { type: 'progress'; stage: string }
  | { type: 'ready'; ms: number }
  | { type: 'initError'; error: string }
  | { type: 'result'; id: number; result: RunResult }
  | { type: 'matched'; id: number; result: MatchResult };

const post = (m: WorkerMessage) => self.postMessage(m);

let runner: Promise<LevelRunner> | null = null;

/** A base URL that's never really fetched: requests for files under it are answered from `files`. */
const FILES_BASE = 'https://pyodide.files.invalid/';

/** Loads Pyodide from files handed over in memory. */
async function loadFromFiles(files: PyodideFiles) {
  const realFetch = self.fetch.bind(self);
  self.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url === `${FILES_BASE}pyodide.asm.wasm`) return Promise.resolve(new Response(files.wasm, { headers: { 'content-type': 'application/wasm' } }));
    if (url.startsWith(FILES_BASE)) return Promise.resolve(new Response(null, { status: 404 }));
    return realFetch(input, init);
  };
  const asmUrl = URL.createObjectURL(new Blob([files.asm], { type: 'text/javascript' }));
  const asm = (await import(/* @vite-ignore */ asmUrl)) as { default: NonNullable<Parameters<typeof loadPyodide>[0]>['createPyodideModule'] };
  return loadPyodide({
    indexURL: FILES_BASE,
    createPyodideModule: asm.default,
    stdLibURL: URL.createObjectURL(new Blob([files.stdlib], { type: 'application/zip' })),
    lockFileContents: files.lock,
    packageBaseUrl: FILES_BASE,
  });
}

function getRunner(files?: PyodideFiles): Promise<LevelRunner> {
  if (runner) return runner;
  const started = performance.now();
  post({ type: 'progress', stage: 'Loading Python (about 12 MB, first time only)…' });
  // The extension copies the Pyodide runtime files to /pyodide/ at build time.
  const loading = files ? loadFromFiles(files) : loadPyodide({ indexURL: new URL('/pyodide/', self.location.href).href });
  runner = loading
    .then((py) => {
      post({ type: 'progress', stage: 'Starting Python…' });
      const r = createLevelRunner(py);
      post({ type: 'ready', ms: Math.round(performance.now() - started) });
      return r;
    })
    .catch((e: unknown) => {
      runner = null; // allow a retry
      const error = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
      post({ type: 'initError', error });
      throw e;
    });
  return runner;
}

self.onmessage = async (event: MessageEvent<WorkerRequest>) => {
  const msg = event.data;
  if (msg.type === 'init') {
    await getRunner(msg.files).catch(() => {});
    return;
  }
  const error = (e: unknown) => ({ ok: false as const, error: e instanceof Error ? e.message : String(e) });
  if (msg.type === 'match') {
    let result: MatchResult;
    try {
      result = (await getRunner()).match(msg.request);
    } catch (e) {
      result = error(e);
    }
    post({ type: 'matched', id: msg.id, result });
    return;
  }
  let result: RunResult;
  try {
    result = (await getRunner()).run(msg.sharedCode, msg.levelCode, msg.seed);
  } catch (e) {
    result = error(e);
  }
  post({ type: 'result', id: msg.id, result });
};
