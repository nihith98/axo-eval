import { describe, expect, it } from 'vitest';
import { parseArgs } from '../src/cli.js';

describe('parseArgs', () => {
  it('parses the run size and chunking flags', () => {
    const args = parseArgs([
      'run',
      'https://docs.example.com',
      '--questions', '6',
      '--pages', '10',
      '--grounding-chars', '120000',
      '--chunk-size', '1200',
      '--max-chunks', '30',
      '--chunks-per-page', '2',
      '--min-quote-chars', '25',
    ]);
    expect(args).toMatchObject({
      url: 'https://docs.example.com',
      questions: 6,
      pages: 10,
      groundingChars: 120_000,
      chunkSize: 1200,
      maxChunks: 30,
      chunksPerPage: 2,
      minQuoteChars: 25,
    });
  });

  it('leaves unset knobs undefined so core defaults apply', () => {
    const args = parseArgs(['run', 'https://docs.example.com', '--mock']);
    expect(args).toMatchObject({ url: 'https://docs.example.com', mock: true });
    if (args === 'help') throw new Error('unreachable');
    expect(args.groundingChars).toBeUndefined();
    expect(args.chunkSize).toBeUndefined();
    expect(args.maxChunks).toBeUndefined();
    expect(args.chunksPerPage).toBeUndefined();
    expect(args.minQuoteChars).toBeUndefined();
  });

  it('rejects unknown options', () => {
    expect(() => parseArgs(['run', 'https://docs.example.com', '--chunks'])).toThrow(/Unknown option/);
  });
});
