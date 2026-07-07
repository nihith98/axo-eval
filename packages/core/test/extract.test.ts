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
});

describe('extractTitle', () => {
  it('extracts and decodes the title', () => {
    expect(extractTitle('<title>Docs &amp; Guides</title>')).toBe('Docs & Guides');
  });
  it('returns undefined when absent', () => {
    expect(extractTitle('<h1>x</h1>')).toBeUndefined();
  });
});
