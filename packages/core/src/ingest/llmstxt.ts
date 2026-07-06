import { fetchDoc } from './fetcher.js';

export interface LlmsTxtResult {
  /** 'llms-full.txt' | 'llms.txt' | null */
  kind: 'llms-full.txt' | 'llms.txt' | null;
  /** Raw content of the found file. */
  content: string;
  /** Absolute page URLs linked from llms.txt (empty for llms-full). */
  links: string[];
}

/**
 * Discover llms-full.txt / llms.txt at the origin root.
 * Prefers llms-full.txt as a grounding doc; llms.txt also yields page links.
 */
export async function discoverLlmsTxt(siteUrl: string): Promise<LlmsTxtResult> {
  const origin = new URL(siteUrl).origin;

  const full = await fetchDoc(`${origin}/llms-full.txt`);
  if (full && full.status === 200 && looksLikeText(full)) {
    return { kind: 'llms-full.txt', content: full.body, links: [] };
  }

  const plain = await fetchDoc(`${origin}/llms.txt`);
  if (plain && plain.status === 200 && looksLikeText(plain)) {
    return { kind: 'llms.txt', content: plain.body, links: parseLinks(plain.body, origin) };
  }

  return { kind: null, content: '', links: [] };
}

function looksLikeText(doc: { contentType: string; body: string }): boolean {
  if (/text\/(plain|markdown)/i.test(doc.contentType)) return true;
  // Some servers mislabel; reject obvious HTML error pages.
  return !/^\s*<!doctype html|^\s*<html/i.test(doc.body);
}

/** Parse markdown links out of an llms.txt body into absolute URLs. */
export function parseLinks(markdown: string, baseOrigin: string): string[] {
  const links: string[] = [];
  for (const m of markdown.matchAll(/\[[^\]]*\]\(([^)\s]+)\)/g)) {
    try {
      const abs = new URL(m[1], baseOrigin).toString();
      if (abs.startsWith('http')) links.push(abs);
    } catch {
      // skip malformed URLs
    }
  }
  return [...new Set(links)];
}
