/**
 * Lightweight HTML -> readable text extraction. Strips scripts, styles, and
 * chrome (nav/header/footer/aside); preserves headings, paragraphs, list
 * items, code blocks, and table cell text. Good enough for question
 * derivation and judge grounding; swappable for a real converter later.
 */

export function extractTitle(html: string): string | undefined {
  const m = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  return m ? decodeEntities(m[1].trim()).slice(0, 200) : undefined;
}

export function htmlToText(html: string): string {
  let s = html;
  // Drop non-content regions entirely.
  s = s.replace(/<head[\s\S]*?<\/head>/gi, ' ');
  s = s.replace(/<script[\s\S]*?<\/script>/gi, ' ');
  s = s.replace(/<style[\s\S]*?<\/style>/gi, ' ');
  s = s.replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ');
  s = s.replace(/<(nav|header|footer|aside)[\s\S]*?<\/\1>/gi, ' ');
  s = s.replace(/<!--[\s\S]*?-->/g, ' ');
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
