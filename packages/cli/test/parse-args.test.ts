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

  it('parses --ctx into contextTokens (D9)', () => {
    const args = parseArgs(['run', 'https://docs.example.com', '--ctx', '4096']);
    expect(args).toMatchObject({ contextTokens: 4096 });
  });

  it('applies the local-small preset, with explicit flags overriding (D9)', () => {
    const preset = parseArgs(['run', 'https://docs.example.com', '--preset', 'local-small']);
    expect(preset).toMatchObject({
      questions: 6,
      pages: 10,
      chunkSize: 800,
      groundingChars: 3000,
      contextTokens: 4096,
    });
    // The chunk budget now derives from --questions instead of being pinned by
    // the preset (see planChunkBudget); explicit overrides still win as flags.
    expect(preset.maxChunks).toBeUndefined();
    expect(preset.chunksPerPage).toBeUndefined();
    // An explicit flag beats the preset default for the same knob.
    const overridden = parseArgs([
      'run', 'https://docs.example.com', '--preset', 'local-small', '--questions', '10', '--ctx', '8192',
    ]);
    expect(overridden).toMatchObject({ questions: 10, contextTokens: 8192, chunkSize: 800 });
  });

  it('rejects an unknown preset (D9)', () => {
    expect(() => parseArgs(['run', 'https://docs.example.com', '--preset', 'bogus'])).toThrow(/preset/i);
  });

  it('parses per-role temperature and seed flags (D11)', () => {
    const args = parseArgs([
      'run', 'https://docs.example.com',
      '--target-temperature', '0.2',
      '--judge-temperature', '0',
      '--question-temperature', '0',
      '--seed', '7',
    ]);
    expect(args).toMatchObject({
      targetTemperature: 0.2,
      judgeTemperature: 0,
      questionTemperature: 0,
      seed: 7,
    });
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
