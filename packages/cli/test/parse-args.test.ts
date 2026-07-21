import { describe, expect, it } from 'vitest';
import type { EvalReport } from '@axo/core';
import { parseArgs, summarize } from '../src/cli.js';

function fakeReport(groundingSource: EvalReport['groundingSource']): EvalReport {
  const cond = { accuracy: 0.5, correct: 1, partial: 0, incorrect: 1, hallucinations: 0, graded: 2 };
  return {
    schemaVersion: 1,
    site: { url: 'https://docs.example.com', title: 'Example' },
    generatedAt: new Date().toISOString(),
    target: { model: 'mock:default' },
    groundingSource,
    scores: { cold: cond, grounded: { ...cond, accuracy: 0.75, correct: 2, incorrect: 0 }, delta: 0.25 },
    questions: [],
    warnings: [],
    config: { maxQuestions: 4, maxPages: 3, questionModel: 'mock:default', judgeModel: 'mock:default' },
  };
}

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

describe('summarize', () => {
  it('labels the grounded line with the actual source, not a hardcoded llms.txt', () => {
    expect(summarize(fakeReport('extracted-pages'), './out')).toContain('Grounded (extracted-pages):');
    expect(summarize(fakeReport('llms-full.txt'), './out')).toContain('Grounded (llms-full.txt):');
  });

  it('never prints llms.txt when the site had none', () => {
    expect(summarize(fakeReport('extracted-pages'), './out')).not.toContain('llms.txt');
    expect(summarize(fakeReport('none'), './out')).not.toContain('llms.txt');
  });
});
