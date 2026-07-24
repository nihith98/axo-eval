import { describe, expect, it } from 'vitest';
import { chunkPages, deriveQuestions } from '../src/pipeline/questions.js';
import type { LlmClient } from '../src/llm/client.js';
import type { EvalAudit, IngestedPage } from '../src/types.js';

const page = (url: string, text: string): IngestedPage => ({ url, text });

const stubClient = (response: string): LlmClient => ({
  model: 'stub',
  complete: async () => response,
});

// Distinct, low-overlap sentences: within-page chunks stay dissimilar (so they
// aren't flagged as near-duplicates) while carrying real words and punctuation.
const sentence = (tag: string, i: number) =>
  `${tag}alpha${i} ${tag}bravo${i} ${tag}charlie${i} ${tag}delta${i} ${tag}echo${i} ${tag}foxtrot${i} covers ${tag}golf${i} ${tag}hotel${i} clearly.`;
const prose = (tag: string, n: number) => Array.from({ length: n }, (_, i) => sentence(tag, i)).join(' ');

describe('chunkPages', () => {
  it('interleaves chunks across pages instead of letting one page fill the budget', () => {
    const pages = [
      page('https://e.com/huge', prose('huge', 200)),
      page('https://e.com/b', prose('bee', 40)),
      page('https://e.com/c', prose('cee', 20)),
    ];
    const chunks = chunkPages(pages);
    const urls = new Set(chunks.map((c) => c.url));
    expect(urls).toEqual(new Set(['https://e.com/huge', 'https://e.com/b', 'https://e.com/c']));
    // The first pass round-robins across all pages.
    expect(new Set(chunks.slice(0, 3).map((c) => c.url)).size).toBe(3);
  });

  it('caps chunks per page', () => {
    const pages = [page('https://e.com/huge', prose('huge', 200)), page('https://e.com/b', prose('bee', 40))];
    const chunks = chunkPages(pages);
    const hugeCount = chunks.filter((c) => c.url === 'https://e.com/huge').length;
    expect(hugeCount).toBeLessThanOrEqual(3);
  });

  it('honors custom chunking options', () => {
    const chunks = chunkPages([page('https://e.com/a', prose('aa', 120))], { chunkSize: 800, maxChunksPerPage: 5 });
    expect(chunks).toHaveLength(5); // capped per page
    // Total budget override caps the output.
    const capped = chunkPages(
      [page('https://e.com/a', prose('aa', 120)), page('https://e.com/b', prose('bb', 120))],
      { chunkSize: 800, maxChunksPerPage: 5, maxChunks: 4 },
    );
    expect(capped).toHaveLength(4);
  });

  it('never cuts a chunk mid-word or mid-sentence', () => {
    // Distinct-vocabulary sentences so the dup gate doesn't collapse them.
    const text = Array.from({ length: 12 }, (_, i) => sentence('mid', i)).join(' ');
    // chunkSize sits between one sentence and two, so each chunk is a whole sentence.
    const chunks = chunkPages([page('https://e.com/p', text)], {
      chunkSize: 130,
      maxChunksPerPage: 20,
      minChunkWords: 3,
    });
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks) {
      expect(c.text.trim()).toMatch(/[.!?]$/); // ends at a sentence boundary
      for (const w of c.text.trim().split(/\s+/)) expect(text).toContain(w); // no partial words
    }
    // Chunks reconstruct the source exactly — nothing lost or split.
    expect(chunks.map((c) => c.text.trim()).join(' ').replace(/\s+/g, ' ')).toBe(text);
  });

  it('rejects chunks under the minimum word count', () => {
    const chunks = chunkPages(
      [page('https://e.com/tiny', 'Too short here.'), page('https://e.com/full', prose('full', 30))],
      { minChunkWords: 8 },
    );
    expect(chunks.some((c) => c.url === 'https://e.com/tiny')).toBe(false);
    expect(chunks.some((c) => c.url === 'https://e.com/full')).toBe(true);
  });

  it('rejects chunks that are mostly link/label text', () => {
    const menu = ['- Home', '- Pricing', '- Docs', '- Blog', '- About', '- Contact', '- Login', '- Careers'].join('\n');
    const chunks = chunkPages(
      [page('https://e.com/menu', menu), page('https://e.com/real', prose('real', 30))],
      { minChunkWords: 3 }, // pass the word gate so link-ratio is what rejects it
    );
    expect(chunks.some((c) => c.url === 'https://e.com/menu')).toBe(false);
    expect(chunks.some((c) => c.url === 'https://e.com/real')).toBe(true);
  });

  it('rejects near-duplicate chunks above the similarity threshold', () => {
    const base = prose('dup', 20); // small enough to be a single chunk
    const nearDup = base.replace('dupalpha0', 'dupalphaZERO'); // one token differs
    const chunks = chunkPages([page('https://e.com/a', base), page('https://e.com/b', nearDup)]);
    expect(chunks).toHaveLength(1);
    expect(chunks[0].url).toBe('https://e.com/a');
    // A genuinely different page is still kept.
    const withDifferent = chunkPages([page('https://e.com/a', base), page('https://e.com/c', prose('other', 20))]);
    expect(new Set(withDifferent.map((c) => c.url)).size).toBe(2);
  });

  it('drops exact-duplicate content served under two URLs', () => {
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

  it('explains a silent zero-question result when items use the wrong field names', async () => {
    // A small model returned valid JSON, but named the fields "q"/"answer"
    // instead of "question"/"quote" — every item is dropped. The warning must
    // name the keys it actually saw so the failure isn't opaque.
    const client = stubClient(
      JSON.stringify([
        { q: 'What is the rate limit?', answer: 'It is 120/min.' },
        { q: 'How do webhooks work?', answer: 'HTTP callbacks.' },
      ]),
    );
    const warnings: string[] = [];
    const questions = await deriveQuestions(client, pages, 5, warnings);
    expect(questions).toHaveLength(0);
    const diag = warnings.find((w) => w.startsWith('Question derivation parsed'));
    expect(diag).toBeDefined();
    expect(diag).toContain('kept 0');
    expect(diag).toMatch(/saw keys:.*\bq\b/); // reports the actual keys
    expect(diag).toContain('answer');
  });

  it('recovers questions wrapped in an object ({ questions: [...] })', async () => {
    const client = stubClient(
      JSON.stringify({
        questions: [
          {
            question: 'What is the default rate limit?',
            chunkIndex: 1,
            quote: 'The default rate limit is 120 requests per minute per project',
          },
        ],
      }),
    );
    const questions = await deriveQuestions(client, pages, 5, []);
    expect(questions).toHaveLength(1);
    expect(questions[0].question).toContain('rate limit');
  });

  it('records raw LLM output and inputs into the audit sink (for later inspection)', async () => {
    const rawOutput = JSON.stringify([
      {
        question: 'What is the default rate limit?',
        chunkIndex: 1,
        quote: 'The default rate limit is 120 requests per minute per project',
      },
    ]);
    const client = stubClient(rawOutput);
    const audit: EvalAudit = {};
    const questions = await deriveQuestions(client, pages, 5, [], {}, audit);
    expect(questions).toHaveLength(1);
    // Verbatim model output is captured...
    expect(audit.derivationRawOutputs).toEqual([rawOutput]);
    expect(audit.parsedItemCount).toBe(1);
    // ...along with the inputs it saw.
    expect(audit.derivationPrompt).toContain('CHUNK 0');
    expect(audit.chunks?.length).toBeGreaterThan(0);
  });

  it('captures raw output in the audit even when the model output is unparseable', async () => {
    const garbage = 'The [Dashboard] page has no machine-readable answer, sorry!';
    const client = stubClient(garbage);
    const audit: EvalAudit = {};
    const warnings: string[] = [];
    const questions = await deriveQuestions(client, pages, 5, warnings, {}, audit);
    expect(questions).toHaveLength(0);
    // Both attempts are recorded verbatim so the failure can be audited.
    expect(audit.derivationRawOutputs).toEqual([garbage, garbage]);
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
