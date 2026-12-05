// Builds for the content scripts, each one self-contained classic script (content scripts
// can't import ES module chunks). Run after the main build, once per script:
// CONTENT=explain (zyBooks pages, content.js) and CONTENT=ask (HuskyCT pages, ask.js).
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';

const root = fileURLToPath(new URL('.', import.meta.url));
const SCRIPTS = { explain: { entry: 'src/content/explain.ts', file: 'content.js', name: 'plusetExplain' }, ask: { entry: 'src/content/ask.ts', file: 'ask.js', name: 'plusetAsk' } };
const script = SCRIPTS[(process.env.CONTENT ?? 'explain') as keyof typeof SCRIPTS];
if (!script) throw new Error(`Unknown CONTENT=${process.env.CONTENT}`);

/**
 * Chrome refuses content scripts containing Unicode noncharacters such as U+FFFF
 * ("isn't UTF-8 encoded"), and KaTeX's lexer has one in a regex. Escape every
 * non-ASCII UTF-16 unit as \\uXXXX, which means the same thing in strings, regexes and identifiers.
 */
function asciiOnly(): Plugin {
  return {
    name: 'ascii-only',
    generateBundle(_, bundle) {
      for (const chunk of Object.values(bundle)) {
        if (chunk.type !== 'chunk') continue;
        chunk.code = chunk.code.replace(/[^\x00-\x7f]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
      }
    },
  };
}

export default defineConfig({
  plugins: [asciiOnly()],
  build: {
    outDir: 'dist',
    emptyOutDir: false,
    target: 'chrome120',
    lib: {
      entry: `${root}${script.entry}`,
      formats: ['iife'],
      name: script.name,
      fileName: () => script.file,
    },
  },
});
