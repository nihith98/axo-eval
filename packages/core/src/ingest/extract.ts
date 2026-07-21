/**
 * Lightweight HTML -> readable text extraction. Removes scripts, styles, and
 * page chrome (nav/header/footer/aside, cookie/consent banners, skip links,
 * search widgets) before flattening, so question derivation anchors to real
 * documentation prose instead of navigation labels. Preserves headings,
 * paragraphs, list items, code blocks, and table cell text. Regex-based and
 * dependency-free; swappable for a real DOM converter later.
 */

export function extractTitle(html: string): string | undefined {
  // Read from the raw <head> before it is stripped for text extraction.
  const m = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  return m ? decodeEntities(m[1].trim()).slice(0, 200) : undefined;
}

/** Void elements have no closing tag, so they never wrap strippable content. */
const VOID_TAGS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input',
  'link', 'meta', 'param', 'source', 'track', 'wbr',
]);

/** Elements removed wholesale (tag + contents), regardless of attributes. */
const CHROME_TAGS = new Set([
  'head', 'script', 'style', 'noscript', 'template', 'svg', 'iframe',
  'form', 'button', 'nav', 'header', 'footer', 'aside', 'dialog',
]);

/** ARIA landmark roles that mark non-content regions. */
const CHROME_ROLE = /^(navigation|banner|contentinfo|complementary|search|menu|menubar|dialog|alertdialog|tablist|toolbar)$/i;

/**
 * High-signal chrome tokens for class/id matching. Deliberately excludes bare
 * "header"/"footer" (common on content title wrappers) — those are covered by
 * the semantic <header>/<footer> tags instead — to avoid stripping real
 * headings.
 */
const CHROME_WORDS = new Set([
  'nav', 'navbar', 'navigation', 'menu', 'sidebar', 'breadcrumb', 'breadcrumbs',
  'cookie', 'cookies', 'consent', 'gdpr', 'skip', 'toc', 'pagination', 'pager',
  'masthead', 'topbar', 'offcanvas', 'hamburger', 'drawer', 'announcement',
  'newsletter', 'searchbar', 'searchbox',
]);

function hasChromeToken(value: string): boolean {
  return value
    .split(/\s+/)
    .some((tok) => tok.split(/[-_]+/).some((part) => CHROME_WORDS.has(part.toLowerCase())));
}

function isChromeAttrs(attrs: string): boolean {
  const role = /\brole\s*=\s*["']?\s*([a-z]+)/i.exec(attrs)?.[1];
  if (role && CHROME_ROLE.test(role)) return true;
  const cls = /\bclass\s*=\s*["']([^"']*)["']/i.exec(attrs)?.[1] ?? '';
  const id = /\bid\s*=\s*["']([^"']*)["']/i.exec(attrs)?.[1] ?? '';
  return hasChromeToken(cls) || hasChromeToken(id);
}

/** Locate the matching close tag for `tag`, honoring nesting of the same tag. */
function findMatchingClose(html: string, tag: string, from: number): number {
  const re = new RegExp(`<(/?)(${tag})(?=[\\s/>])[^>]*>`, 'gi');
  re.lastIndex = from;
  let depth = 1;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    if (m[0].endsWith('/>')) continue;
    if (m[1] === '/') {
      if (--depth === 0) return re.lastIndex;
    } else {
      depth++;
    }
  }
  return -1; // unbalanced — caller keeps the content rather than dropping it
}

/**
 * Remove elements (tag + contents) matched by `shouldStrip`, nesting-aware.
 * Collects non-overlapping ranges in one left-to-right pass, skipping the
 * interior of a removed element so nested chrome is dropped with its parent.
 */
function stripElements(html: string, shouldStrip: (tag: string, attrs: string) => boolean): string {
  const tagRe = /<([a-zA-Z][a-zA-Z0-9:-]*)([^>]*)>/g;
  const ranges: Array<[number, number]> = [];
  let m: RegExpExecArray | null;
  while ((m = tagRe.exec(html))) {
    const tag = m[1].toLowerCase();
    const attrs = m[2];
    if (m[0].endsWith('/>') || VOID_TAGS.has(tag)) continue;
    if (!shouldStrip(tag, attrs)) continue;
    const end = findMatchingClose(html, tag, tagRe.lastIndex);
    if (end === -1) continue;
    ranges.push([m.index, end]);
    tagRe.lastIndex = end;
  }
  if (ranges.length === 0) return html;
  let out = '';
  let last = 0;
  for (const [s, e] of ranges) {
    out += html.slice(last, s) + ' ';
    last = e;
  }
  return out + html.slice(last);
}

export function htmlToText(html: string): string {
  let s = html;
  s = s.replace(/<!--[\s\S]*?-->/g, ' ');
  // Drop non-content regions entirely (chrome tags + attribute-flagged containers).
  s = stripElements(s, (tag, attrs) => CHROME_TAGS.has(tag) || isChromeAttrs(attrs));
  // Skip-navigation links ("Skip to main content") often sit outside any landmark.
  s = s.replace(/<a\b[^>]*>\s*skip\s+to\b[\s\S]*?<\/a>/gi, ' ');
  // Keep heading structure as markdown-ish markers.
  s = s.replace(/<h([1-6])[^>]*>([\s\S]*?)<\/h\1>/gi, (_m, lvl, inner) => {
    return `\n\n${'#'.repeat(Number(lvl))} ${stripTags(inner)}\n\n`;
  });
  // Preserve code blocks.
  s = s.replace(/<pre[^>]*>([\s\S]*?)<\/pre>/gi, (_m, inner) => `\n\`\`\`\n${stripTags(inner)}\n\`\`\`\n`);
  // Block-level separators.
  s = s.replace(/<\/(p|div|li|tr|section|article|blockquote|td|th)>/gi, '\n');
  s = s.replace(/<(br|hr)\s*\/?>/gi, '\n');
  s = s.replace(/<li[^>]*>/gi, '- ');
  // Remove remaining tags.
  s = stripTags(s);
  s = decodeEntities(s);
  // Collapse whitespace.
  s = s
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .join('\n');
  s = s.replace(/\n{3,}/g, '\n\n').trim();
  return s;
}

function stripTags(s: string): string {
  return s.replace(/<[^>]+>/g, ' ');
}

function decodeEntities(s: string): string {
  const map: Record<string, string> = {
    '&amp;': '&',
    '&lt;': '<',
    '&gt;': '>',
    '&quot;': '"',
    '&#39;': "'",
    '&apos;': "'",
    '&nbsp;': ' ',
    '&mdash;': '—',
    '&ndash;': '–',
    '&hellip;': '…',
  };
  return s
    .replace(/&#(\d+);/g, (_m, code) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_m, code) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/&[a-z]+;/gi, (m) => map[m.toLowerCase()] ?? ' ');
}
