import { fetchDoc } from './fetcher.js';

/**
 * Sitemap fallback: fetch /sitemap.xml and return page URLs (same origin),
 * preferring docs-looking paths. Handles one level of sitemap indexes.
 */
export async function discoverSitemapUrls(siteUrl: string, cap: number): Promise<string[]> {
  const origin = new URL(siteUrl).origin;
  const doc = await fetchDoc(`${origin}/sitemap.xml`);
  if (!doc || doc.status !== 200) return [];

  let urls = extractLocs(doc.body);

  // Sitemap index: fetch first few child sitemaps.
  const childSitemaps = urls.filter((u) => u.endsWith('.xml')).slice(0, 3);
  if (childSitemaps.length > 0 && urls.every((u) => u.endsWith('.xml'))) {
    urls = [];
    for (const sm of childSitemaps) {
      const child = await fetchDoc(sm);
      if (child && child.status === 200) urls.push(...extractLocs(child.body));
      if (urls.length >= cap * 4) break;
    }
  }

  const sameOrigin = urls.filter((u) => {
    try {
      return new URL(u).origin === origin && !u.endsWith('.xml');
    } catch {
      return false;
    }
  });

  const docsFirst = [
    ...sameOrigin.filter((u) => /docs|guide|reference|api|faq|help/i.test(u)),
    ...sameOrigin.filter((u) => !/docs|guide|reference|api|faq|help/i.test(u)),
  ];
  return [...new Set(docsFirst)].slice(0, cap);
}

function extractLocs(xml: string): string[] {
  return [...xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)].map((m) => m[1]);
}
