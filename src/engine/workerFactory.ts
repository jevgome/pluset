// Starts the Python worker: the extension's way (the Obsidian plugin's build swaps in
// obsidian/engineWorker.ts). Returns the worker and the message that starts Python in it.

import type { WorkerRequest } from './worker';

export async function createEngineWorker(): Promise<{ worker: Worker; init: WorkerRequest; transfer?: Transferable[] }> {
  return { worker: new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' }), init: { type: 'init' } };
}
