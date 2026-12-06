// Builds the Obsidian plugin into dist-obsidian/: main.js (CommonJS, as Obsidian loads it),
// styles.css and manifest.json. "npm run plugin:install" copies them into your vault.
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';

const root = fileURLToPath(new URL('.', import.meta.url));

/** The Python engine doesn't run in Obsidian yet: practice panels get a stand-in that says so. */
function stubEngine(): Plugin {
  return {
    name: 'pluset-stub-engine',
    enforce: 'pre',
    resolveId(source) {
      if (/(^|\/)engine\/client(\.ts)?$/.test(source)) return `${root}obsidian/engineStub.ts`;
      return null;
    },
  };
}

/**
 * Splits CSS into its top-level rules (minified CSS: no comments; Pluset's and KaTeX's styles
 * have no braces inside strings).
 */
export function topLevelRules(css: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < css.length; i++) {
    const c = css[i];
    if (c === '{') depth++;
    else if (c === '}' && --depth === 0) {
      out.push(css.slice(start, i + 1).trim());
      start = i + 1;
    } else if (c === ';' && depth === 0) {
      out.push(css.slice(start, i + 1).trim());
      start = i + 1;
    }
  }
  const rest = css.slice(start).trim();
  if (rest) out.push(rest);
  return out.filter(Boolean);
}

/**
 * Scopes every rule to .pluset-view (with CSS nesting), so the extension's page-wide styles (body,
 * button...) apply only inside Pluset's view. Fonts and animations stay global, as they must.
 * Drops KaTeX's woff and ttf fonts (Obsidian reads woff2). Then adds obsidian/plugin.css as it is.
 */
export function scopeCss(css: string, extra: string): string {
  const global: string[] = [];
  const scoped: string[] = [];
  for (const rule of topLevelRules(css)) (/^@(font-face|keyframes|charset|import)\b/.test(rule) ? global : scoped).push(rule);
  const fonts = global.join('\n').replace(/,\s*url\(["']?data:font\/(woff|ttf|truetype)[^)]*\)\s*format\(["']?(woff|truetype)["']?\)/g, '');
  return `${fonts}\n.pluset-view {\n${scoped.join('\n')}\n}\n${extra}`;
}

function scopeStyles(): Plugin {
  return {
    name: 'pluset-scope-css',
    // On the written file: Vite adds the stylesheet to the bundle after other plugins' hooks have run.
    writeBundle() {
      const out = `${root}dist-obsidian/styles.css`;
      writeFileSync(out, scopeCss(readFileSync(out, 'utf8'), readFileSync(`${root}obsidian/plugin.css`, 'utf8')));
      copyFileSync(`${root}obsidian/manifest.json`, `${root}dist-obsidian/manifest.json`);
    },
  };
}

export default defineConfig({
  plugins: [stubEngine(), scopeStyles()],
  // public/ is the extension's (icons for Chrome).
  publicDir: false,
  build: {
    outDir: 'dist-obsidian',
    emptyOutDir: true,
    target: 'chrome120',
    // KaTeX's fonts go inside styles.css: a plugin is just its main.js, styles.css and manifest.json.
    assetsInlineLimit: () => true,
    cssCodeSplit: false,
    lib: {
      entry: `${root}obsidian/main.ts`,
      formats: ['cjs'],
      fileName: () => 'main.js',
      cssFileName: 'styles',
    },
    rollupOptions: {
      external: ['obsidian', 'electron', ...builtinModules, ...builtinModules.map((m) => `node:${m}`)],
      output: { exports: 'default' },
    },
  },
});
