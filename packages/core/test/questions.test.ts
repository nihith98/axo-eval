import { describe, expect, it } from 'vitest';
import { chunkPages, deriveQuestions, productNameFromHost, productNameFromTitle, qualifyQuestion } from '../src/pipeline/questions/index.js';
import { questionPrompt } from '../src/pipeline/prompts.js';
import type { LlmClient } from '../src/llm/client.js';
import type { EvalAudit, IngestedPage } from '../src/types.js';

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

describe('questionPrompt asks for a category mix (IMPROVEMENTS.md #2)', () => {
  it('defines all four categories and asks for a JSON category field', () => {
    const p = questionPrompt('### CHUNK 0\ntext', 5);
    for (const c of ['direct', 'semantic-stress', 'ambiguous', 'edge-case']) expect(p).toContain(c);
    expect(p).toMatch(/mix across the set/i);
    expect(p).toContain('"category"');
  });
});

describe('questionPrompt names the product (D12)', () => {
  it('instructs the model to name the product when known', () => {
    const p = questionPrompt('### CHUNK 0\ntext', 5, 'Stripe');
    expect(p).toContain('Stripe');
    expect(p.toLowerCase()).toMatch(/name .*\bproduct\b|do not (write|use).*the (api|platform)/i);
  });

  it('omits the naming rule when the product is unknown (regression)', () => {
    const p = questionPrompt('### CHUNK 0\ntext', 5);
    expect(p).toContain('### CHUNK 0');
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

  // D8 — recoverable questions must survive malformed JSON envelopes.
  const RATE = 'The default rate limit is 120 requests per minute per project';
  const KEY = 'The x-api-key header is required for every request and keys rotate every 90 days';

  it('salvages every question from a small-model concatenated-array reply', async () => {
    // gemma emitted `[{q1}]\n,{q2}]\n,{q3}]` — only q1 survived first-value parsing.
    const out =
      `[{"question":"Q1 rate limit?","chunkIndex":0,"quote":"${RATE}"}]\n` +
      `,{"question":"Q2 api key?","chunkIndex":0,"quote":"${KEY}"}]\n` +
      `,{"question":"Q3 limit again?","chunkIndex":0,"quote":"${RATE}"}]`;
    const questions = await deriveQuestions(stubClient(out), pages, 5, []);
    expect(questions.map((q) => q.question)).toEqual(['Q1 rate limit?', 'Q2 api key?', 'Q3 limit again?']);
  });

  it('recovers the complete questions from a truncated array (generation cut off)', async () => {
    const out =
      `[{"question":"Q1 rate limit?","chunkIndex":0,"quote":"${RATE}"},` +
      `{"question":"Q2 api key?","chunkIndex":0,"quote":"${KEY}"},` +
      `{"question":"Q3 cut off?","chunkIndex":0,"quote":"The default rate`;
    const questions = await deriveQuestions(stubClient(out), pages, 5, []);
    expect(questions.map((q) => q.question)).toEqual(['Q1 rate limit?', 'Q2 api key?']);
  });

  it('drops only the smart-quote-corrupted question, keeping the rest', async () => {
    // Q2's question value is closed with ” instead of "; the array is otherwise valid.
    const out =
      `[{"question":"Q1 rate limit?","chunkIndex":0,"quote":"${RATE}"},` +
      `{"question":"Q2 curly?”,"chunkIndex":0,"quote":"${KEY}"},` +
      `{"question":"Q3 limit again?","chunkIndex":0,"quote":"${RATE}"}]`;
    const questions = await deriveQuestions(stubClient(out), pages, 5, []);
    const texts = questions.map((q) => q.question);
    expect(texts).toContain('Q1 rate limit?');
    expect(texts).toContain('Q3 limit again?');
    expect(questions.length).toBeGreaterThanOrEqual(2);
  });

  it('still recovers a wrapper object without double-counting (regression)', async () => {
    const out = JSON.stringify({
      questions: [{ question: 'Just one?', chunkIndex: 0, quote: RATE }],
    });
    const questions = await deriveQuestions(stubClient(out), pages, 5, []);
    expect(questions).toHaveLength(1);
    expect(questions[0].question).toBe('Just one?');
  });

  it('never requests the whole context window as the derivation completion (D9)', async () => {
    const captured: number[] = [];
    const client: LlmClient = {
      model: 'stub',
      complete: async ({ maxTokens }) => {
        captured.push(maxTokens ?? -1);
        return { text: JSON.stringify([{ question: 'What is the rate limit?', chunkIndex: 0, quote: RATE }]) };
      },
    };
    await deriveQuestions(client, pages, 6, [], { contextTokens: 4096 });
    expect(captured[0]).toBeGreaterThan(0);
    expect(captured[0]).toBeLessThan(4096);
  });

  it('trims chunks and warns when the prompt would overflow the window (D9)', async () => {
    const many = Array.from({ length: 10 }, (_, i) => page(`https://e.com/p${i}`, prose(`pg${i}`, 60)));
    let promptChars = 0;
    const client: LlmClient = {
      model: 'stub',
      complete: async ({ prompt }) => {
        promptChars = prompt.length;
        return { text: JSON.stringify([{ question: 'Q?', chunkIndex: 0, quote: sentence('pg0', 0) }]) };
      },
    };
    const warnings: string[] = [];
    await deriveQuestions(client, many, 12, warnings, { contextTokens: 4096 });
    expect(promptChars).toBeLessThan(4096 * 0.7 * 4); // under ~70% of the window
    expect(warnings.some((w) => /context window/i.test(w))).toBe(true);
  });

  it('shrinks the prompt and retries when the model returns empty output (D14)', async () => {
    // gemma returns nothing for a big derivation prompt but succeeds on a small
    // one (the 0.1.4 danger zone). Derivation must shrink-and-retry, not resend.
    const distinct = Array.from({ length: 6 }, (_, i) =>
      page(`https://e.com/p${i}`, `Details ${i}. ${sentence('pg' + i, 0)} ${prose('pg' + i, 18)}`),
    );
    const client: LlmClient = {
      model: 'stub',
      complete: async ({ prompt }) => {
        const chunkCount = (prompt.match(/### CHUNK/g) ?? []).length;
        if (chunkCount > 2) return { text: '' }; // empty for oversized prompts
        return { text: JSON.stringify([{ question: 'What is the rate limit?', chunkIndex: 0, quote: RATE }]) };
      },
    };
    const warnings: string[] = [];
    const questions = await deriveQuestions(client, distinct, 6, warnings, { maxChunksPerPage: 1 });
    expect(questions.length).toBeGreaterThan(0);
    expect(warnings.some((w) => /empty output/i.test(w))).toBe(true);
  });

  it('leaves the completion budget alone when no window is configured (D9)', async () => {
    const captured: number[] = [];
    const client: LlmClient = {
      model: 'stub',
      complete: async ({ maxTokens }) => {
        captured.push(maxTokens ?? -1);
        return { text: JSON.stringify([{ question: 'What is the rate limit?', chunkIndex: 0, quote: RATE }]) };
      },
    };
    await deriveQuestions(client, pages, 6, []);
    expect(captured[0]).toBeGreaterThanOrEqual(1024);
  });

  it('derives at deterministic temperature 0 by default, honoring an override (D11)', async () => {
    const captured: Array<{ temperature?: number; seed?: number }> = [];
    const client: LlmClient = {
      model: 'stub',
      complete: async ({ temperature, seed }) => {
        captured.push({ temperature, seed });
        return { text: JSON.stringify([{ question: 'What is the rate limit?', chunkIndex: 0, quote: RATE }]) };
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
      JSON.stringify([{ question: 'What does the API return on error?', chunkIndex: 1, quote: RATE }]),
    );
    const questions = await deriveQuestions(client, pages, 5, [], { productName: 'Stripe' });
    expect(questions).toHaveLength(1);
    expect(questions[0].question).toContain('Stripe');
  });

  it('keeps a valid category tag from the model', async () => {
    const client = stubClient(
      JSON.stringify([
        {
          question: 'What is the default rate limit at the boundary?',
          chunkIndex: 1,
          quote: 'The default rate limit is 120 requests per minute per project',
          category: 'edge-case',
        },
      ]),
    );
    const questions = await deriveQuestions(client, pages, 5, []);
    expect(questions[0].category).toBe('edge-case');
  });

  it('defaults to "direct" when the model omits or mis-tags category, and warns', async () => {
    const client = stubClient(
      JSON.stringify([
        {
          question: 'What is the default rate limit?',
          chunkIndex: 1,
          quote: 'The default rate limit is 120 requests per minute per project',
        },
        {
          question: 'What is the x-api-key header for?',
          chunkIndex: 0,
          quote: 'The x-api-key header is required for every request and keys rotate every 90 days',
          category: 'not-a-real-category',
        },
      ]),
    );
    const warnings: string[] = [];
    const questions = await deriveQuestions(client, pages, 5, warnings);
    expect(questions.map((q) => q.category)).toEqual(['direct', 'direct']);
    // Silent all-direct fallback would make the category work look like a
    // no-op on a small model that ignores the new field — must be surfaced.
    expect(warnings.some((w) => /ignored the "category" field/.test(w))).toBe(true);
  });

  it('does not warn about categories when the model tags a real mix', async () => {
    const client = stubClient(
      JSON.stringify([
        {
          question: 'What is the default rate limit?',
          chunkIndex: 1,
          quote: 'The default rate limit is 120 requests per minute per project',
          category: 'direct',
        },
        {
          question: 'What happens right at the rate limit boundary?',
          chunkIndex: 0,
          quote: 'The x-api-key header is required for every request and keys rotate every 90 days',
          category: 'edge-case',
        },
      ]),
    );
    const warnings: string[] = [];
    await deriveQuestions(client, pages, 5, warnings);
    expect(warnings.some((w) => /ignored the "category" field/.test(w))).toBe(false);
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
