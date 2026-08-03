import { describe, expect, it } from 'vitest';
import { chunkPages, deriveQuestions, productNameFromHost, productNameFromTitle, qualifyQuestion } from '../src/pipeline/questions/index.js';
import { SINGLE_QUESTION_MAX_TOKENS } from '../src/pipeline/questions/derive.js';
import type { LlmClient } from '../src/llm/client.js';
import type { IngestedPage } from '../src/types.js';

const page = (url: string, text: string): IngestedPage => ({ url, text });

const stubClient = (response: string): LlmClient => ({
  model: 'stub',
  complete: async () => ({ text: response }),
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

describe('qualifyQuestion (D12 — name the product so cold is not handicapped)', () => {
  it('injects the product name into a deictic question', () => {
    expect(qualifyQuestion('How do I authenticate with the API?', 'Stripe')).toBe(
      "How do I authenticate with Stripe's API?",
    );
  });

  it('leaves a question that already names the product unchanged', () => {
    const q = 'How do I use Stripe Connect?';
    expect(qualifyQuestion(q, 'Stripe')).toBe(q);
  });

  it('leaves a non-deictic, unnamed question unchanged (cannot safely rewrite)', () => {
    const q = 'How do webhooks work?';
    expect(qualifyQuestion(q, 'Stripe')).toBe(q);
  });

  it('is a no-op without a product name', () => {
    const q = 'How do I use the API?';
    expect(qualifyQuestion(q, undefined)).toBe(q);
  });
});

describe('productNameFromTitle (D12)', () => {
  it('extracts the product from a docs title', () => {
    expect(productNameFromTitle('Stripe Documentation')).toBe('Stripe');
    expect(productNameFromTitle('Stripe | Payments Infrastructure')).toBe('Stripe');
    expect(productNameFromTitle('Stripe')).toBe('Stripe');
  });

  it('returns undefined for a missing title', () => {
    expect(productNameFromTitle(undefined)).toBeUndefined();
  });
});

describe('productNameFromHost (D15 — fallback when the site title is not extracted)', () => {
  it('derives the product from a docs hostname', () => {
    expect(productNameFromHost('https://docs.stripe.com/')).toBe('Stripe');
    expect(productNameFromHost('https://developer.acme.com/guide')).toBe('Acme');
    expect(productNameFromHost('https://vercel.com/docs')).toBe('Vercel');
  });

  it('returns undefined for a non-URL', () => {
    expect(productNameFromHost('not a url')).toBeUndefined();
  });
});

describe('deriveQuestions', () => {
  // Two pages, ~1.7k chars each: one chunk apiece at the default chunk size,
  // in round-robin order [auth, limits].
  const pages = [
    page('https://e.com/auth', `Authentication details. ${'The x-api-key header is required for every request and keys rotate every 90 days. '.repeat(20)}`),
    page('https://e.com/limits', `Rate limit details. ${'The default rate limit is 120 requests per minute per project for all plans. '.repeat(20)}`),
  ];

  const RATE = 'The default rate limit is 120 requests per minute per project';

  it('drops questions whose quote is too thin to judge against', async () => {
    const client = stubClient(JSON.stringify({ question: 'What about auth?', quote: 'Auth' }));
    const questions = await deriveQuestions(client, pages, 5, []);
    expect(questions).toHaveLength(0);
  });

  it('honors a custom minQuoteChars threshold', async () => {
    // 23-char quote, verbatim from the auth page: dropped at the default
    // threshold, kept at a lower one.
    const client = stubClient(
      JSON.stringify({ question: 'What about auth?', quote: 'Authentication details.' }),
    );
    expect(await deriveQuestions(client, pages, 5, [])).toHaveLength(0);
    expect(await deriveQuestions(client, pages, 5, [], { minQuoteChars: 10 })).toHaveLength(1);
  });

  it('dedupes questions with identical text', async () => {
    // Boilerplate repeated across pages makes models emit the same question
    // per chunk (this happened: 12 identical SardineCon banner questions).
    // Every chunk yields a usable question here — only the seen-set collapses them.
    const client: LlmClient = {
      model: 'stub',
      complete: async ({ prompt }) => {
        const body =
          prompt.match(/DOCUMENTATION EXCERPT \(source: [^)]+\):\n([\s\S]*?)\n\nRules:/)?.[1] ?? '';
        return {
          text: JSON.stringify({
            question: 'What is the default rate limit?',
            quote: body.trim().slice(0, 120),
          }),
        };
      },
    };
    const questions = await deriveQuestions(client, pages, 5, []);
    expect(questions).toHaveLength(1);
  });

  it('never requests the whole context window as the derivation completion (D9)', async () => {
    const captured: number[] = [];
    const client: LlmClient = {
      model: 'stub',
      complete: async ({ maxTokens }) => {
        captured.push(maxTokens ?? -1);
        return { text: JSON.stringify({ question: 'What is the rate limit?', quote: RATE }) };
      },
    };
    await deriveQuestions(client, pages, 6, [], { contextTokens: 4096 });
    expect(captured[0]).toBeGreaterThan(0);
    expect(captured[0]).toBeLessThanOrEqual(SINGLE_QUESTION_MAX_TOKENS);
    expect(captured[0]).toBeLessThan(4096 / 2);
  });

  it('leaves the completion budget alone when no window is configured (D9)', async () => {
    const captured: number[] = [];
    const client: LlmClient = {
      model: 'stub',
      complete: async ({ maxTokens }) => {
        captured.push(maxTokens ?? -1);
        return { text: JSON.stringify({ question: 'What is the rate limit?', quote: RATE }) };
      },
    };
    await deriveQuestions(client, pages, 6, []);
    expect(captured[0]).toBe(SINGLE_QUESTION_MAX_TOKENS);
  });

  it('derives at deterministic temperature 0 by default, honoring an override (D11)', async () => {
    const captured: Array<{ temperature?: number; seed?: number }> = [];
    const client: LlmClient = {
      model: 'stub',
      complete: async ({ temperature, seed }) => {
        captured.push({ temperature, seed });
        return { text: JSON.stringify({ question: 'What is the rate limit?', quote: RATE }) };
      },
    };
    await deriveQuestions(client, pages, 5, []);
    expect(captured[0].temperature).toBe(0);
    captured.length = 0;
    await deriveQuestions(client, pages, 5, [], { temperature: 0.7, seed: 42 });
    expect(captured[0].temperature).toBe(0.7);
    expect(captured[0].seed).toBe(42);
  });

  it('names the product in derived questions when given one (D12)', async () => {
    const client = stubClient(
      JSON.stringify({ question: 'What does the API return on error?', quote: RATE }),
    );
    const questions = await deriveQuestions(client, pages, 5, [], { productName: 'Stripe' });
    expect(questions).toHaveLength(1);
    expect(questions[0].question).toContain('Stripe');
  });

  it('attaches the full chunk as judge context', async () => {
    const client = stubClient(
      JSON.stringify({ question: 'What is the default rate limit?', quote: RATE }),
    );
    const questions = await deriveQuestions(client, pages, 5, []);
    expect(questions[0].sourceContext).toBeDefined();
    expect(questions[0].sourceContext!.length).toBeGreaterThan(questions[0].sourcePassage.length);
    expect(questions[0].sourceContext).toContain('rate limit');
  });

  it('derives the full requested count when the docs have enough content', async () => {
    // Five distinct pages, each long enough for several chunks. MockClient
    // returns one question per chunk, so the only thing that can cap the
    // result below 8 is the chunk budget.
    const { MockClient } = await import('../src/llm/mock.js');
    const site = Array.from({ length: 5 }, (_, p) =>
      page(`https://e.com/p${p}`, prose(`page${p}`, 60)),
    );
    const warnings: string[] = [];
    const questions = await deriveQuestions(new MockClient(), site, 8, warnings);
    expect(questions).toHaveLength(8);
  });
});
