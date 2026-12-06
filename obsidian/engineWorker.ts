// Starts the Python worker in Obsidian (the plugin build uses this in place of
// src/engine/workerFactory.ts). The worker's code is inside main.js, and Pyodide's runtime files
// are read from the plugin's folder and handed to it, so nothing is loaded from a URL.

import type { WorkerRequest } from '../src/engine/worker';
import PythonWorker from '../src/engine/worker?worker&inline';

type ReadFile = (name: string) => Promise<ArrayBuffer>;

let readPyodideFile: ReadFile | null = null;

/** Where the plugin keeps Pyodide's files (set by the plugin when it loads). */
export function usePyodideFiles(read: ReadFile): void {
  readPyodideFile = read;
}

export async function createEngineWorker(): Promise<{ worker: Worker; init: WorkerRequest; transfer: Transferable[] }> {
  const read = readPyodideFile;
  if (!read) throw new Error('the plugin hasn’t said where Python’s files are');
  let asm: ArrayBuffer, wasm: ArrayBuffer, stdlib: ArrayBuffer, lock: ArrayBuffer;
  try {
    [asm, wasm, stdlib, lock] = await Promise.all(['pyodide.asm.mjs', 'pyodide.asm.wasm', 'python_stdlib.zip', 'pyodide-lock.json'].map(read)) as [ArrayBuffer, ArrayBuffer, ArrayBuffer, ArrayBuffer];
  } catch (e) {
    throw new Error(`Python’s files are missing from the plugin’s folder (reinstall the plugin with “npm run plugin:install”): ${e instanceof Error ? e.message : String(e)}`);
  }
  return {
    worker: new PythonWorker(),
    init: { type: 'init', files: { asm, wasm, stdlib, lock: new TextDecoder().decode(lock) } },
    transfer: [asm, wasm, stdlib],
  };
}
