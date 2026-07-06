import { fetchDoc } from './fetcher.js';
import { extractTitle, htmlToText } from './extract.js';
import { discoverLlmsTxt, parseLinks } from './llmstxt.js';
import { discoverSitemapUrls } from './sitemap.js';
import type { IngestResult, IngestedPage, ProgressCallback } from '../types.js';

/**
 * Ingest a docs source: discover llms.txt, collect page URLs
 * (llms.txt links -> sitemap -> same-origin links from the start page),
 * fetch and extract up to maxPages pages, and pick the grounding doc.
 */
export async function ingest(
  url: string,
  maxPages: number,
  onProgress?: ProgressCallback,
): Promise<IngestResult> {
  const warnings: string[] = [];
  const progress = (message: string, current?: number, total?: number) =>
    onProgress?.({ stage: 'fetch', message, current, total });

  progress('Checking for llms.txt');
  const llms = await discoverLlmsTxt(url);

  // Collect candidate page URLs.
  let pageUrls: string[] = [];
  if (llms.links.length > 0) {
    pageUrls = llms.links;
  } else {
    progress('Checking sitemap.xml');
    pageUrls = await discoverSitemapUrls(url, maxPages);
  }

  // Always include the start URL first.
  pageUrls = [url, ...pageUrls.filter((u) => u !== url)];

  const pages: IngestedPage[] = [];
  let siteTitle: string | undefined;

  for (const [i, pageUrl] of pageUrls.slice(0, maxPages).entries()) {
    progress(`Fetching ${pageUrl}`, i + 1, Math.min(pageUrls.length, maxPages));
    const doc = await fetchDoc(pageUrl);
    if (!doc || doc.status >= 400) {
      warnings.push(`Failed to fetch ${pageUrl}${doc ? ` (HTTP ${doc.status})` : ''}`);
      continue;
    }
    const isHtml = /text\/html/i.test(doc.contentType) || /^\s*<!doctype|<html/i.test(doc.body);
    const text = isHtml ? htmlToText(doc.body) : doc.body.trim();
    if (text.length < 200) {
      warnings.push(`Skipped ${pageUrl}: too little extractable text`);
      continue;
    }
    const title = isHtml ? extractTitle(doc.body) : undefined;
    if (!siteTitle && title) siteTitle = title;
    pages.push({ url: doc.url, title, text });
  }

  // If the start page had links and we still have almost nothing, follow
  // same-origin links from the start page as a last resort.
  if (pages.length <= 1 && llms.kind === null) {
    const start = await fetchDoc(url);
    if (start && /text\/html/i.test(start.contentType)) {
      const origin = new URL(url).origin;
      const hrefs = [...start.body.matchAll(/href="([^"#?]+)"/g)]
        .map((m) => {
          try {
            return new URL(m[1], url).toString();
          } catch {
            return null;
          }
        })
        .filter((u): u is string => Boolean(u && u.startsWith(origin) && u !== url));
      for (const link of [...new Set(hrefs)].slice(0, maxPages - pages.length)) {
        const doc = await fetchDoc(link);
        if (!doc || doc.status >= 400) continue;
        const text = htmlToText(doc.body);
        if (text.length >= 200) pages.push({ url: doc.url, title: extractTitle(doc.body), text });
      }
    }
  }

  // Grounding doc preference: llms-full.txt > llms.txt > extracted pages.
  let groundingDoc = '';
  let groundingSource: IngestResult['groundingSource'] = 'none';
  if (llms.kind === 'llms-full.txt') {
    groundingDoc = llms.content;
    groundingSource = 'llms-full.txt';
  } else if (llms.kind === 'llms.txt') {
    groundingDoc = llms.content;
    groundingSource = 'llms.txt';
  } else if (pages.length > 0) {
    groundingDoc = pages.map((p) => `# ${p.title ?? p.url}\n${p.text}`).join('\n\n---\n\n');
    groundingSource = 'extracted-pages';
    warnings.push(
      'No llms.txt found at origin root - grounded condition uses extracted page text instead.',
    );
  }

  return { pages, groundingDoc, groundingSource, siteTitle, warnings };
}

export { parseLinks };
