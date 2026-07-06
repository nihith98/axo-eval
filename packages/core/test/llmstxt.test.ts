import { describe, expect, it } from 'vitest';
import { parseLinks } from '../src/ingest/llmstxt.js';

describe('parseLinks', () => {
  it('extracts absolute and relative markdown links', () => {
    const md = `# Product
> Summary line

## Docs
- [Auth](/docs/auth): how to authenticate
- [Limits](https://docs.example.com/limits)
- [broken](notaurl but fine)
`;
    const links = parseLinks(md, 'https://example.com');
    expect(links).toContain('https://example.com/docs/auth');
    expect(links).toContain('https://docs.example.com/limits');
  });

  it('dedupes links', () => {
    const md = '[a](/x) [b](/x)';
    expect(parseLinks(md, 'https://e.com')).toEqual(['https://e.com/x']);
  });
});
