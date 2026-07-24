import { describe, expect, it } from 'vitest';
import { planGrounding } from '../src/pipeline/grounding.js';
import type { DerivedQuestion, IngestResult } from '../src/types.js';

const q = (over: Partial<DerivedQuestion>): DerivedQuestion => ({
  question: 'q?',
  sourceUrl: 'https://x/a',
  sourcePassage: 'passage',
  sourceContext: 'context',
  ...over,
});

describe('planGrounding (D6 — ground in page content, never the llms.txt index)', () => {
  it('uses page content, not the llms.txt index, when the content fits (full-context)', () => {
    const ingested: IngestResult = {
      pages: [
        { url: 'https://x/auth', title: 'Auth', text: 'API keys expire after 90 days by default.' },
        { url: 'https://x/limits', title: 'Limits', text: 'The default rate limit is 120 requests per minute.' },
      ],
      // The index carries a marker that appears ONLY in the index, never in the pages.
      groundingDoc: '# Acme\n- [Auth](/auth): keys\n- [Limits](/limits): quotas INDEX_ONLY_MARKER',
      groundingSource: 'llms.txt',
      warnings: [],
    };
    const questions = [q({ sourceUrl: 'https://x/limits', sourcePassage: 'The default rate limit is 120 requests per minute.' })];
    const warnings: string[] = [];

    const plan = planGrounding(ingested, questions, 60_000, warnings);

    expect(plan.mode).toBe('full-context');
    expect(plan.perQuestion[0]).toContain('120 requests per minute'); // the tested fact is present
    expect(plan.perQuestion[0]).not.toContain('INDEX_ONLY_MARKER'); // the index is never used as grounding
  });

  it('retrieves each question its own source page when content exceeds the budget (navigated-retrieval)', () => {
    const pageA = `AAA ${'a'.repeat(400)} FACT_A ${'a'.repeat(400)}`;
    const pageB = `BBB ${'b'.repeat(400)} FACT_B ${'b'.repeat(400)}`;
    const ingested: IngestResult = {
      pages: [
        { url: 'https://x/a', text: pageA },
        { url: 'https://x/b', text: pageB },
      ],
      groundingDoc: 'llms.txt index',
      groundingSource: 'llms.txt',
      warnings: [],
    };
    const questions = [
      q({ sourceUrl: 'https://x/a', sourcePassage: 'FACT_A' }),
      q({ sourceUrl: 'https://x/b', sourcePassage: 'FACT_B' }),
    ];
    const warnings: string[] = [];

    const plan = planGrounding(ingested, questions, 300, warnings);

    expect(plan.mode).toBe('navigated-retrieval');
    // Each question is grounded in its own page (windowed around the answer), not the other's.
    expect(plan.perQuestion[0]).toContain('FACT_A');
    expect(plan.perQuestion[0]).not.toContain('FACT_B');
    expect(plan.perQuestion[1]).toContain('FACT_B');
    expect(plan.perQuestion[1]).not.toContain('FACT_A');
    expect(warnings.some((w) => /navigated retrieval/i.test(w))).toBe(true);
  });

  it('loads a curated llms-full.txt whole when it fits', () => {
    const ingested: IngestResult = {
      pages: [{ url: 'https://x/a', text: 'page text' }],
      groundingDoc: 'FULL DOC: the default rate limit is 120 requests per minute.',
      groundingSource: 'llms-full.txt',
      warnings: [],
    };
    const plan = planGrounding(ingested, [q({})], 60_000, []);
    expect(plan.mode).toBe('full-context');
    expect(plan.perQuestion[0]).toBe(ingested.groundingDoc);
  });

  it('caps the grounding window to the context budget so it fits the model (D13)', () => {
    // A page far larger than the 4096-token window must be windowed down, not
    // stuffed whole (which returned empty grounded answers in the 0.1.4 matrix).
    const bigPage = `${'A'.repeat(50_000)} THE_TESTED_FACT ${'B'.repeat(50_000)}`;
    const ingested: IngestResult = {
      pages: [{ url: 'https://x/a', text: bigPage }],
      groundingDoc: 'llms.txt index',
      groundingSource: 'llms.txt',
      warnings: [],
    };
    const questions = [q({ sourceUrl: 'https://x/a', sourcePassage: 'THE_TESTED_FACT' })];
    // maxGroundingChars is generous (60k) but the 4096-token window is the real cap.
    const plan = planGrounding(ingested, questions, 60_000, [], 4096);
    expect(plan.mode).toBe('navigated-retrieval');
    expect(plan.perQuestion[0].length).toBeLessThanOrEqual(9000); // ~half the window in chars
    expect(plan.perQuestion[0]).toContain('THE_TESTED_FACT'); // windowed around the answer
  });

  it('ignores the context budget when no window is given (regression)', () => {
    const ingested: IngestResult = {
      pages: [{ url: 'https://x/a', text: 'API keys expire after 90 days by default.' }],
      groundingDoc: 'idx',
      groundingSource: 'llms.txt',
      warnings: [],
    };
    const plan = planGrounding(ingested, [q({ sourceUrl: 'https://x/a', sourcePassage: 'keys' })], 60_000, []);
    expect(plan.mode).toBe('full-context');
  });

  it('reports mode "none" when there is no grounding or no questions', () => {
    const none: IngestResult = { pages: [], groundingDoc: '', groundingSource: 'none', warnings: [] };
    expect(planGrounding(none, [q({})], 60_000, []).mode).toBe('none');

    const hasDoc: IngestResult = {
      pages: [{ url: 'https://x/a', text: 'page' }],
      groundingDoc: 'doc',
      groundingSource: 'extracted-pages',
      warnings: [],
    };
    expect(planGrounding(hasDoc, [], 60_000, []).mode).toBe('none');
  });
});
