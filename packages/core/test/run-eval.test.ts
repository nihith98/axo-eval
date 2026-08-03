import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runEval } from '../src/index.js';
import { renderBadge } from '../src/report/badge.js';
import { renderHtml } from '../src/report/html.js';
import { renderMarkdown } from '../src/report/markdown.js';
import { deriveQuestions } from '../src/pipeline/questions/index.js';
import { MockClient } from '../src/llm/mock.js';
import type { EvalAudit, EvalReport, IngestedPage } from '../src/types.js';
import { startFixtureSite } from './fixture-site.js';

const page = (url: string, text: string): IngestedPage => ({ url, text });
// Distinct, low-overlap sentences: within-page chunks stay dissimilar (so they
// aren't flagged as near-duplicates) while carrying real words and punctuation.
const sentence = (tag: string, i: number) =>
  `${tag}alpha${i} ${tag}bravo${i} ${tag}charlie${i} ${tag}delta${i} ${tag}echo${i} ${tag}foxtrot${i} covers ${tag}golf${i} ${tag}hotel${i} clearly.`;
const prose = (tag: string, n: number) =>
  Array.from({ length: n }, (_, i) => sentence(tag, i)).join(' ');

describe('runEval end-to-end (mock models, fixture site)', () => {
  let site: Awaited<ReturnType<typeof startFixtureSite>>;
  let report: EvalReport;

  beforeAll(async () => {
    site = await startFixtureSite();
    report = await runEval({
      url: `${site.baseUrl}/`,
      targetModel: 'mock:default',
      questionModel: 'mock:default',
      judgeModel: 'mock:default',
      maxQuestions: 6,
      maxPages: 5,
    });
  });

  afterAll(async () => {
    await site.close();
  });

  it('produces a complete schema-v1 report', () => {
    expect(report.schemaVersion).toBe(1);
    expect(report.groundingSource).toBe('llms.txt');
    // D6: grounding never stuffs the llms.txt index; the small fixture's real
    // page content fits whole, so every question sees it (full-context).
    expect(report.groundingMode).toBe('full-context');
    expect(report.questions.length).toBeGreaterThan(0);
    expect(report.questions.length).toBeLessThanOrEqual(6);
    for (const q of report.questions) {
      expect(q.sourcePassage.length).toBeGreaterThan(0);
      expect(q.sourceUrl).toContain('127.0.0.1');
    }
  });

  it('grades every answer', () => {
    for (const q of report.questions) {
      expect(q.answers.cold.verdict).toBeDefined();
      expect(q.answers.grounded.verdict).toBeDefined();
    }
  });

  it('shows grounding helping (mock is seeded that way)', () => {
    expect(report.scores.grounded.accuracy).toBeGreaterThanOrEqual(report.scores.cold.accuracy);
    expect(report.scores.delta).toBeCloseTo(
      report.scores.grounded.accuracy - report.scores.cold.accuracy,
    );
  });

  it('carries a non-direct category through derivation, scoring, and byCategory (IMPROVEMENTS.md #1/#2)', () => {
    // Proves the category *plumbing* end-to-end (derivation -> scoring ->
    // report). It does NOT exercise the judge unanswerable-scoping fix
    // itself — MockClient's judge() never returns 'unanswerable', so this
    // passes regardless of that prompt logic. That fix is covered separately
    // by judge.test.ts's prompt-content assertions; behavioral confirmation
    // needs a live judge run (see TASKS.md Verification section).
    const nonDirect = report.questions.find((q) => q.category && q.category !== 'direct');
    expect(nonDirect).toBeDefined();
    const category = nonDirect!.category!;
    expect(nonDirect!.answers.grounded.unanswerable).not.toBe(true);
    expect(nonDirect!.answers.grounded.verdict).toBeDefined();

    expect(report.scores.grounded.byCategory?.[category]?.graded).toBeGreaterThan(0);
    expect(report.scores.cold.byCategory?.[category]?.graded).toBeGreaterThan(0);
    // Category breakdown must sum back to the flat totals, not just exist.
    const sumGraded = Object.values(report.scores.grounded.byCategory ?? {}).reduce(
      (n, s) => n + s.graded,
      0,
    );
    expect(sumGraded).toBe(report.scores.grounded.graded);
  });

  it('renders all three report formats from the same report', () => {
    const html = renderHtml(report);
    expect(html).toContain('Agent Answer Accuracy');
    expect(html).toContain('<!doctype html>');
    expect(html).not.toContain('src="http'); // self-contained: no external assets
    // Category breakdown is present since this report has non-direct questions.
    expect(html).toContain('Accuracy by question category');

    const badge = renderBadge(report);
    expect(badge).toContain('<svg');
    expect(badge).toContain('agent answer accuracy');

    const md = renderMarkdown(report);
    expect(md).toContain('| Condition | Accuracy |');
    expect(md).toContain('Accuracy by question category');
    expect(md).toContain('Grounding delta');
  });

  it('does not treat llms.txt itself as a content page when given its URL', async () => {
    const r = await runEval({
      url: `${site.baseUrl}/llms.txt`,
      targetModel: 'mock:default',
      questionModel: 'mock:default',
      judgeModel: 'mock:default',
      maxQuestions: 6,
      maxPages: 5,
    });
    expect(r.questions.length).toBeGreaterThan(0);
    for (const q of r.questions) {
      expect(q.sourceUrl).not.toMatch(/llms(-full)?\.txt$/);
    }
  });

  it('never labels grounding as llms.txt when the site has none', async () => {
    const noLlms = await startFixtureSite({ llmsTxt: false });
    try {
      const r = await runEval({
        url: `${noLlms.baseUrl}/docs/auth`,
        targetModel: 'mock:default',
        questionModel: 'mock:default',
        judgeModel: 'mock:default',
        maxQuestions: 4,
        maxPages: 3,
      });
      expect(r.groundingSource).toBe('extracted-pages');

      // The grounding label must reflect the real source, never a hardcoded llms.txt.
      expect(renderMarkdown(r)).toContain('Grounded (extracted-pages)');
      expect(renderHtml(r)).toContain('extracted-pages');

      // No surface may mention llms.txt — except the warnings block, which
      // legitimately reports that no llms.txt was found. Strip it, then assert.
      const clean = { ...r, warnings: [] };
      for (const out of [renderMarkdown(clean), renderHtml(clean), renderBadge(clean)]) {
        expect(out).not.toContain('llms.txt');
      }
    } finally {
      await noLlms.close();
    }
  });

  it('surfaces the underlying cause when question derivation fails', async () => {
    await expect(
      runEval({
        url: `${site.baseUrl}/`,
        targetModel: 'mock:default',
        questionModel: 'mock:bad-questions',
        judgeModel: 'mock:default',
        maxPages: 3,
      }),
    ).rejects.toThrow(/Question derivation failed/);
  });

  it('hard-fails on a site with no usable content', async () => {
    const empty = await startFixtureSite({ llmsTxt: false });
    try {
      await expect(
        runEval({
          url: `${empty.baseUrl}/nope-does-not-exist`,
          targetModel: 'mock:default',
          questionModel: 'mock:default',
          judgeModel: 'mock:default',
          maxPages: 2,
        }),
      ).rejects.toThrow(/No usable documentation/);
    } finally {
      await empty.close();
    }
  });
});

// I13: the audit's derivation record has already changed shape once (whole-batch
// derivationPrompt/derivationRawOutputs/parsedItemCount -> per-chunk
// derivationCalls[]) with nothing in the file to say which one a consumer holds.
describe('audit carries a schema version (I13)', () => {
  it('stamps the current version on a successful run', async () => {
    const site = await startFixtureSite();
    try {
      const audit: EvalAudit = {};
      await runEval(
        {
          url: `${site.baseUrl}/`,
          targetModel: 'mock:default',
          questionModel: 'mock:default',
          judgeModel: 'mock:default',
          maxQuestions: 4,
          maxPages: 3,
        },
        undefined,
        audit,
      );
      // 2, not 1: the unversioned shape released as 0.1.5/0.1.6 is version 1 by
      // implication, so no number is ambiguous between the two forms.
      expect(audit.auditSchemaVersion).toBe(2);
      expect(audit.derivationCalls).toBeDefined();
    } finally {
      await site.close();
    }
  });

  it('stamps the version even when the run hard-fails before derivation', async () => {
    const empty = await startFixtureSite({ llmsTxt: false });
    try {
      const audit: EvalAudit = {};
      await expect(
        runEval(
          {
            url: `${empty.baseUrl}/nope-does-not-exist`,
            targetModel: 'mock:default',
            questionModel: 'mock:default',
            judgeModel: 'mock:default',
            maxPages: 2,
          },
          undefined,
          audit,
        ),
      ).rejects.toThrow(/No usable documentation/);
      // The CLI writes questions-audit.json on the failure path too — that file
      // needs a version as much as a successful one does.
      expect(audit.auditSchemaVersion).toBe(2);
    } finally {
      await empty.close();
    }
  });
});

describe('truncated question-model replies degrade loudly (0.1.5 regression)', () => {
  it('completes the run, reports the shortfall, and names the truncation', async () => {
    const warnings: string[] = [];
    const questions = await deriveQuestions(
      new MockClient('truncating'),
      [page('https://e.com/a', prose('aay', 60)), page('https://e.com/b', prose('bee', 60))],
      8,
      warnings,
    );

    // The old behavior: salvage recovers a couple of items, run "succeeds".
    expect(questions.length).toBeLessThan(8);
    expect(warnings.some((w) => w.startsWith('Derived '))).toBe(true);
    expect(warnings.some((w) => w.includes('finish_reason=length'))).toBe(true);
    // Every chunk here is cut before any complete JSON object, so derivation
    // yields zero questions, not merely a shortfall — deriveQuestions also
    // reports the zero-question failure prefix (index.ts hard-fails the whole
    // run on this string when called through runEval).
    expect(warnings.some((w) => w.startsWith('Question derivation failed:'))).toBe(true);
  });
});

describe('renderers stay backward-compatible with an uncategorized report', () => {
  const bare: EvalReport = {
    schemaVersion: 1,
    site: { url: 'https://e.com' },
    generatedAt: new Date().toISOString(),
    target: { model: 'mock:default' },
    groundingSource: 'llms.txt',
    groundingMode: 'full-context',
    scores: {
      cold: { accuracy: 0.5, correct: 1, partial: 0, incorrect: 1, hallucinations: 0, graded: 2 },
      grounded: { accuracy: 1, correct: 2, partial: 0, incorrect: 0, hallucinations: 0, graded: 2 },
      delta: 0.5,
    },
    questions: [],
    warnings: [],
    config: { maxQuestions: 2, maxPages: 1, questionModel: 'mock:default', judgeModel: 'mock:default' },
  };

  it('omits the category table when scores carry no byCategory (older report shape)', () => {
    expect(renderHtml(bare)).not.toContain('Accuracy by question category');
    expect(renderMarkdown(bare)).not.toContain('Accuracy by question category');
  });
});
