// Markdown → HTML for notes (uploaded .md files and the markdown-folder source).
// Covers what course notes use: headings, paragraphs, lists, emphasis, code,
// links, images, pipe tables, blockquotes, rules, and LaTeX math ($…$, $$…$$,
// \(…\), \[…\]) kept intact for KaTeX, plus Obsidian's ![[embeds]], [[wikilinks]] and
// %%comments%%. The result is sanitized when rendered.

/** ![alt](path), ![alt](<path with spaces>), with an optional "title". Run on escaped text, so < > are entities. */
const IMAGE_RE = /!\[([^\]]*)\]\((?:&lt;(.+?)&gt;|([^)\s]+))(?:\s+"[^"]*")?\)/g;
const imageSrc = (raw: string) => {
  const s = raw.replace(/&amp;/g, '&');
  try {
    return decodeURI(s);
  } catch {
    return s;
  }
};

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|svg|bmp|avif)$/i;

/**
 * Obsidian syntax as plain markdown: ![[pic.png|300]] → ![](<pic.png>), ![[Note]] and
 * [[Note|alias]] → their text, %%comments%% dropped.
 */
export function fromObsidian(md: string): string {
  // Code is left alone: [[1, 2]] in Python is a list, not a link.
  return md
    .split(/(```[\s\S]*?```|~~~[\s\S]*?~~~|`[^`\n]+`)/)
    .map((part, i) => (i % 2 ? part : obsidianText(part)))
    .join('');
}

function obsidianText(md: string): string {
  return md
    .replace(/%%[\s\S]*?%%/g, '')
    .replace(/!\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]*))?\]\]/g, (_, target: string, alias?: string) =>
      IMAGE_EXT.test(target.trim()) ? `![${/^\d+(x\d+)?$/.test(alias ?? '') ? '' : (alias ?? '')}](<${target.trim()}>)` : `*${(alias || target).trim()}*`,
    )
    .replace(/\[\[([^\]|]+)(?:\|([^\]]*))?\]\]/g, (_, target: string, alias?: string) => (alias || target.replace(/#\^?/, ' › ')).trim());
}

/** Image references in a markdown note (after Obsidian syntax is converted), in order. */
export function markdownImageRefs(md: string): string[] {
  const text = fromObsidian(md).replace(/```[\s\S]*?```|`[^`\n]+`/g, '');
  const escaped = text.replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return [...new Set([...escaped.matchAll(IMAGE_RE)].map((m) => imageSrc(m[2] ?? m[3] ?? '')))];
}

const escape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export interface MarkdownOptions {
  /** Maps an image reference (path or URL) to the URL to use, or null to drop it. */
  image?: (src: string, alt: string) => string | null;
}

/** Inline markdown: protects math and code first so their characters aren't treated as markup. */
function inline(text: string, opts: MarkdownOptions): string {
  const kept: string[] = [];
  const keep = (html: string) => `\u0000${kept.push(html) - 1}\u0000`;
  let s = text
    .replace(/`([^`]+)`/g, (_, c: string) => keep(`<code>${escape(c)}</code>`))
    .replace(/\$\$([\s\S]+?)\$\$/g, (_, m: string) => keep(`\\[${escape(m)}\\]`))
    .replace(/\\\[([\s\S]+?)\\\]/g, (_, m: string) => keep(`\\[${escape(m)}\\]`))
    .replace(/\\\(([\s\S]+?)\\\)/g, (_, m: string) => keep(`\\(${escape(m)}\\)`))
    .replace(/(^|[^\\$])\$(?!\s)([^$\n]+?)(?<!\s)\$(?!\d)/g, (_, pre: string, m: string) => `${pre}${keep(`\\(${escape(m)}\\)`)}`);
  s = escape(s)
    .replace(IMAGE_RE, (_, alt: string, angled?: string, plain?: string) => {
      const src = imageSrc(angled ?? plain ?? '');
      const url = opts.image ? opts.image(src, alt) : src;
      return url ? keep(`<img src="${url.replace(/"/g, '&quot;')}" alt="${alt.replace(/"/g, '&quot;')}">`) : alt ? `[image: ${alt}]` : '';
    })
    .replace(/\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, (_, label: string, href: string) => `<a href="${href.replace(/"/g, '&quot;')}">${label}</a>`)
    .replace(/\*\*([^*]+)\*\*|__([^_]+)__/g, (_, a?: string, b?: string) => `<b>${a ?? b}</b>`)
    .replace(/(^|[^*\w])\*([^*\s][^*]*?)\*(?!\*)|(^|[^_\w])_([^_\s][^_]*?)_(?!\w)/g, (_, p1?: string, a?: string, p2?: string, b?: string) => `${p1 ?? p2 ?? ''}<i>${a ?? b}</i>`)
    .replace(/~~([^~]+)~~/g, '<s>$1</s>');
  return s.replace(/\u0000(\d+)\u0000/g, (_, i: string) => kept[Number(i)]!);
}

const isTableDivider = (l: string) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(l);
const cells = (l: string) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());

export function markdownToHtml(md: string, opts: MarkdownOptions = {}): string {
  const lines = fromObsidian(md.replace(/\r\n?/g, '\n').replace(/^---\n[\s\S]*?\n---\n/, '')).split('\n'); // drop YAML front matter
  const out: string[] = [];
  let i = 0;
  const para: string[] = [];
  const flush = () => {
    if (para.length) out.push(`<p>${inline(para.join('\n'), opts).replace(/\n/g, ' ')}</p>`);
    para.length = 0;
  };

  while (i < lines.length) {
    const line = lines[i]!;
    // Fenced code.
    const fence = /^\s*(```|~~~)/.exec(line);
    if (fence) {
      flush();
      const body: string[] = [];
      for (i++; i < lines.length && !lines[i]!.trim().startsWith(fence[1]!); i++) body.push(lines[i]!);
      i++;
      out.push(`<pre><code>${escape(body.join('\n'))}</code></pre>`);
      continue;
    }
    // Display math block.
    if (/^\s*\$\$\s*$/.test(line) || /^\s*\\\[\s*$/.test(line)) {
      flush();
      const close = line.includes('$$') ? /^\s*\$\$\s*$/ : /^\s*\\\]\s*$/;
      const body: string[] = [];
      for (i++; i < lines.length && !close.test(lines[i]!); i++) body.push(lines[i]!);
      i++;
      out.push(`<p>\\[${escape(body.join('\n'))}\\]</p>`);
      continue;
    }
    if (!line.trim()) {
      flush();
      i++;
      continue;
    }
    const heading = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (heading) {
      flush();
      const level = Math.min(6, heading[1]!.length + 1); // the unit title is the h1/h2
      out.push(`<h${level}>${inline(heading[2]!, opts)}</h${level}>`);
      i++;
      continue;
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      flush();
      out.push('<hr>');
      i++;
      continue;
    }
    // Table: header row followed by a divider.
    if (line.includes('|') && i + 1 < lines.length && isTableDivider(lines[i + 1]!)) {
      flush();
      const head = cells(line);
      const rows: string[][] = [];
      for (i += 2; i < lines.length && lines[i]!.includes('|') && lines[i]!.trim(); i++) rows.push(cells(lines[i]!));
      out.push(
        `<table><thead><tr>${head.map((c) => `<th>${inline(c, opts)}</th>`).join('')}</tr></thead><tbody>${rows
          .map((r) => `<tr>${r.map((c) => `<td>${inline(c, opts)}</td>`).join('')}</tr>`)
          .join('')}</tbody></table>`,
      );
      continue;
    }
    // Blockquote (Obsidian callouts too).
    if (/^\s*>/.test(line)) {
      flush();
      const body: string[] = [];
      for (; i < lines.length && /^\s*>/.test(lines[i]!); i++) body.push(lines[i]!.replace(/^\s*>\s?/, ''));
      const callout = /^\[!(\w+)\][+-]?\s*(.*)$/.exec(body[0] ?? '');
      if (callout) body[0] = `**${callout[2] || callout[1]![0]!.toUpperCase() + callout[1]!.slice(1)}**`;
      out.push(`<blockquote>${markdownToHtml(body.join('\n'), opts)}</blockquote>`);
      continue;
    }
    // Lists (nested by indentation).
    if (/^\s*([-*+]|\d+[.)])\s+/.test(line)) {
      flush();
      const items: { indent: number; ordered: boolean; text: string }[] = [];
      for (; i < lines.length; i++) {
        const l = lines[i]!;
        const m = /^(\s*)([-*+]|\d+[.)])\s+(?:\[([ xX])\]\s+)?(.*)$/.exec(l);
        if (m) {
          const indent = m[1]!.replace(/\t/g, '    ').length;
          const ordered = /\d/.test(m[2]!);
          // A bulleted list followed by a numbered one (or the reverse) at the top level is a new list.
          if (items.length && indent <= items[0]!.indent && ordered !== items[0]!.ordered) break;
          items.push({ indent, ordered, text: (m[3] !== undefined ? (m[3] === ' ' ? '☐ ' : '☑ ') : '') + m[4]! });
        }
        else if (l.trim() && /^\s+/.test(l) && items.length) items[items.length - 1]!.text += ` ${l.trim()}`;
        else break;
      }
      out.push(renderList(items, 0, items.length, opts));
      continue;
    }
    para.push(line.trim());
    i++;
  }
  flush();
  return out.join('\n');
}

function renderList(items: { indent: number; ordered: boolean; text: string }[], from: number, to: number, opts: MarkdownOptions): string {
  const base = items[from]!.indent;
  const tag = items[from]!.ordered ? 'ol' : 'ul';
  let html = `<${tag}>`;
  for (let k = from; k < to; ) {
    const item = items[k]!;
    let end = k + 1;
    while (end < to && items[end]!.indent > base) end++;
    html += `<li>${inline(item.text, opts)}${end > k + 1 ? renderList(items, k + 1, end, opts) : ''}</li>`;
    k = end;
  }
  return `${html}</${tag}>`;
}

/** The first heading's text, for a unit title. */
export function markdownTitle(md: string): string | null {
  const m = /^\s*#{1,2}\s+(.+?)\s*#*\s*$/m.exec(md);
  return m ? m[1]!.trim() : null;
}
