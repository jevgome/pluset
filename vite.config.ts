import { cpSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';

const root = fileURLToPath(new URL('.', import.meta.url));

/** Pyodide loads its runtime files at run time; ship them with the extension (no remote code in MV3). */
function copyPyodide(): Plugin {
  const files = ['pyodide.asm.mjs', 'pyodide.asm.wasm', 'python_stdlib.zip', 'pyodide-lock.json'];
  return {
    name: 'copy-pyodide',
    apply: 'build',
    writeBundle() {
      const out = `${root}dist/pyodide`;
      mkdirSync(out, { recursive: true });
      for (const f of files) cpSync(`${root}node_modules/pyodide/${f}`, `${out}/${f}`);
    },
  };
}

/**
 * pdf.js loads these at run time, when a PDF needs them: the decoders for scanned pages
 * (JBIG2, JPEG 2000) and colour profiles, and fonts and character maps a PDF doesn't embed.
 * Without them those pages come out blank or missing their writing.
 */
function copyPdfjsResources(): Plugin {
  return {
    name: 'copy-pdfjs-resources',
    apply: 'build',
    writeBundle() {
      for (const dir of ['wasm', 'cmaps', 'standard_fonts', 'iccs']) cpSync(`${root}node_modules/pdfjs-dist/${dir}`, `${root}dist/pdfjs/${dir}`, { recursive: true });
    },
  };
}

export default defineConfig({
  base: './',
  // Set by scripts/dev-deploy.mjs: such a build reloads itself when a newer one is in place (src/devReload.ts).
  define: { __PLUSET_DEV_BUILD__: JSON.stringify(process.env.PLUSET_DEV_BUILD ?? '') },
  plugins: [copyPyodide(), copyPdfjsResources()],
  optimizeDeps: { exclude: ['pyodide'] },
  worker: { format: 'es' },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'chrome120',
    // Preload links need a DOM, which the service worker doesn't have; local files load fast anyway.
    modulePreload: false,
    rollupOptions: {
      input: {
        app: `${root}app.html`,
        offscreen: `${root}offscreen.html`,
        background: `${root}src/background.ts`,
      },
      output: {
        // The manifest points at a fixed service-worker filename.
        entryFileNames: (chunk) =>
          chunk.name === 'background' ? 'background.js' : 'assets/[name]-[hash].js',
      },
    },
  },
  test: {
    include: ['tests/**/*.test.ts'],
  },
});
