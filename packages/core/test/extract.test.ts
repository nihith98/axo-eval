import { describe, expect, it } from 'vitest';
import { extractTitle, htmlToText } from '../src/ingest/extract.js';

describe('htmlToText', () => {
  it('strips scripts, styles, head and nav chrome', () => {
    const html = `<html><head><title>Page Title Text</title><style>.x{color:red}</style></head><body>
      <nav><a href="/">Home</a></nav>
      <script>alert('hi')</script>
      <p>Real content here about rate limits.</p>
      <footer>copyright</footer></body></html>`;
    const text = htmlToText(html);
    expect(text).toContain('Real content here about rate limits.');
    expect(text).not.toContain('alert');
    expect(text).not.toContain('color:red');
    expect(text).not.toContain('Home');
    expect(text).not.toContain('copyright');
    expect(text).not.toContain('Page Title Text');
  });

  it('keeps heading structure and code blocks', () => {
    const html = `<h2>Authentication</h2><p>Use API keys.</p><pre>curl -H "x-api-key: KEY"</pre>`;
    const text = htmlToText(html);
    expect(text).toContain('## Authentication');
    expect(text).toContain('curl -H "x-api-key: KEY"');
  });

  it('decodes entities', () => {
    expect(htmlToText('<p>a &amp; b &lt;c&gt; &#65;</p>')).toBe('a & b <c> A');
  });

  it('returns only the real paragraph from a page that is mostly chrome', () => {
    // ~80% navigation/boilerplate (skip link, header+nav, search widget, cookie
    // banner, sidebar, footer), one real paragraph in <main>. Mirrors what a
    // live run against pypi.org hit: questions anchored to "Skip to main content"
    // and truncated search-help text instead of documentation prose.
    const paragraph =
      'The default rate limit is 120 requests per minute per project, and exceeding it returns HTTP 429 with a Retry-After header measured in seconds.';
    const html = `<!doctype html><html><head><title>Acme Docs</title></head><body>
      <a class="skip-link" href="#main">Skip to main content</a>
      <header class="site-header">
        <div class="navbar"><nav><ul>
          <li><a href="/">Home</a></li><li><a href="/pricing">Pricing</a></li>
          <li><a href="/docs">Docs</a></li><li><a href="/blog">Blog</a></li>
          <li><a href="/about">About</a></li><li><a href="/contact">Contact</a></li>
        </ul></nav></div>
        <form role="search">
          <input type="search" placeholder="Search PyPI">
          <button type="submit">Search</button>
          <div class="search-help">Press / to focus, use arrow keys to choose, Enter to select, learn more</div>
        </form>
      </header>
      <div class="cookie-consent">This site uses cookies to ensure you get the best experience. Accept Reject</div>
      <main id="main"><article>
        <p>${paragraph}</p>
      </article></main>
      <aside class="sidebar"><nav><a href="/x">Related</a><a href="/y">See also</a><a href="/z">More</a></nav></aside>
      <footer class="site-footer">Copyright 2026 Acme. Switch to desktop version. Terms Privacy Status</footer>
    </body></html>`;

    const text = htmlToText(html);
    // Only the paragraph survives (normalize whitespace for a stable equality).
    expect(text.replace(/\s+/g, ' ').trim()).toBe(paragraph);
    for (const junk of [
      'Skip', 'Home', 'Pricing', 'Blog', 'arrow keys', 'learn more',
      'cookies', 'Related', 'See also', 'Copyright', 'Switch to desktop',
    ]) {
      expect(text).not.toContain(junk);
    }
  });
});

describe('extractTitle', () => {
  it('extracts and decodes the title', () => {
    expect(extractTitle('<title>Docs &amp; Guides</title>')).toBe('Docs & Guides');
  });
  it('returns undefined when absent', () => {
    expect(extractTitle('<h1>x</h1>')).toBeUndefined();
  });
});
