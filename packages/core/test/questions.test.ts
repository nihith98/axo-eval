import { describe, expect, it } from 'vitest';
import { chunkPages, deriveQuestions } from '../src/pipeline/questions.js';
import type { LlmClient } from '../src/llm/client.js';
import type { IngestedPage } from '../src/types.js';

const page = (url: string, text: string): IngestedPage => ({ url, text });

const stubClient = (response: string): LlmClient => ({
  model: 'stub',
  complete: async () => response,
});

describe('chunkPages', () => {
  it('interleaves chunks across pages instead of letting one page fill the budget', () => {
    const pages = [
      page('https://e.com/huge', 'A'.repeat(80_000)),
      page('https://e.com/b', 'B'.repeat(3_000)),
      page('https://e.com/c', 'C'.repeat(1_000)),
    ];
    const chunks = chunkPages(pages);
    const urls = new Set(chunks.map((c) => c.url));
    expect(urls).toEqual(new Set(['https://e.com/huge', 'https://e.com/b', 'https://e.com/c']));
    // The first pass round-robins across all pages.
    expect(new Set(chunks.slice(0, 3).map((c) => c.url)).size).toBe(3);
  });

  it('caps chunks per page', () => {
    const pages = [page('https://e.com/huge', 'A'.repeat(80_000)), page('https://e.com/b', 'B'.repeat(3_000))];
    const chunks = chunkPages(pages);
    const hugeCount = chunks.filter((c) => c.url === 'https://e.com/huge').length;
    expect(hugeCount).toBeLessThanOrEqual(3);
  });

  it('honors custom chunking options', () => {
    // Distinct content per 1000-char chunk so the dedupe doesn't collapse them.
    const distinct = (seed: string) =>
      Array.from({ length: 5 }, (_, i) => String.fromCharCode(seed.charCodeAt(0) + i).repeat(1000)).join('');
    const chunks = chunkPages([page('https://e.com/a', distinct('A'))], { chunkSize: 1000, maxChunksPerPage: 5 });
    expect(chunks).toHaveLength(5);
    expect(chunks[0].text).toHaveLength(1000);
    // Total budget override caps the output.
    const capped = chunkPages(
      [page('https://e.com/a', distinct('A')), page('https://e.com/b', distinct('G'))],
      { chunkSize: 1000, maxChunksPerPage: 5, maxChunks: 4 },
    );
    expect(capped).toHaveLength(4);
  });

  it('drops chunks whose text duplicates an earlier chunk', () => {
    // Same content served under two URLs (mirrored/duplicate pages).
    const text = `Identical marketing banner. ${'Fraud prevention platform overview. '.repeat(30)}`;
    const pages = [page('https://e.com/', text), page('https://e.com/index.html', text)];
    const chunks = chunkPages(pages);
    expect(chunks).toHaveLength(1);
    expect(chunks[0].url).toBe('https://e.com/');
  });
});

describe('deriveQuestions', () => {
  const pages = [
    page('https://e.com/auth', `Authentication details. ${'The x-api-key header is required for every request and keys rotate every 90 days. '.repeat(20)}`),
    page('https://e.com/limits', `Rate limit details. ${'The default rate limit is 120 requests per minute per project for all plans. '.repeat(20)}`),
  ];

  it('corrects the source attribution when the quote comes from a different chunk', async () => {
    // Model claims chunkIndex 0 but the quote is verbatim from the limits page.
    const client = stubClient(
      JSON.stringify([
        {
          question: 'What is the default rate limit?',
          chunkIndex: 0,
          quote: 'The default rate limit is 120 requests per minute per project',
        },
      ]),
    );
    const warnings: string[] = [];
    const questions = await deriveQuestions(client, pages, 5, warnings);
    expect(questions).toHaveLength(1);
    expect(questions[0].sourceUrl).toBe('https://e.com/limits');
  });

  it('drops questions whose quote is too thin to judge against', async () => {
    const client = stubClient(
      JSON.stringify([
        { question: 'What about auth?', chunkIndex: 0, quote: 'Auth' },
        {
          question: 'What is the default rate limit?',
          chunkIndex: 1,
          quote: 'The default rate limit is 120 requests per minute per project for all plans.',
        },
      ]),
    );
    const warnings: string[] = [];
    const questions = await deriveQuestions(client, pages, 5, warnings);
    expect(questions).toHaveLength(1);
    expect(questions[0].question).toContain('rate limit');
    expect(warnings.some((w) => w.includes('too short'))).toBe(true);
  });

  it('honors a custom minQuoteChars threshold', async () => {
    const client = stubClient(
      JSON.stringify([{ question: 'What about auth?', chunkIndex: 0, quote: 'Authentication details.' }]),
    );
    // 23-char quote: dropped at the default threshold, kept at a lower one.
    expect(await deriveQuestions(client, pages, 5, [])).toHaveLength(0);
    expect(await deriveQuestions(client, pages, 5, [], { minQuoteChars: 10 })).toHaveLength(1);
  });

  it('dedupes questions with identical text', async () => {
    // Boilerplate repeated across pages makes models emit the same question
    // per chunk (this happened: 12 identical SardineCon banner questions).
    const dup = {
      question: 'What is the default rate limit?',
      chunkIndex: 1,
      quote: 'The default rate limit is 120 requests per minute per project',
    };
    const client = stubClient(JSON.stringify([dup, { ...dup, chunkIndex: 0 }, dup]));
    const warnings: string[] = [];
    const questions = await deriveQuestions(client, pages, 5, warnings);
    expect(questions).toHaveLength(1);
    expect(warnings.some((w) => w.includes('duplicate'))).toBe(true);
  });

  it('attaches the full chunk as judge context', async () => {
    const client = stubClient(
      JSON.stringify([
        {
          question: 'What is the default rate limit?',
          chunkIndex: 1,
          quote: 'The default rate limit is 120 requests per minute per project',
        },
      ]),
    );
    const questions = await deriveQuestions(client, pages, 5, []);
    expect(questions[0].sourceContext).toBeDefined();
    expect(questions[0].sourceContext!.length).toBeGreaterThan(questions[0].sourcePassage.length);
    expect(questions[0].sourceContext).toContain('rate limit');
  });
});
