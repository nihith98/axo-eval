import { describe, expect, it } from 'vitest';
import { renderBadge, isLowConfidence, LOW_CONFIDENCE_GRADED } from '../src/report/badge.js';
import { renderMarkdown } from '../src/report/markdown.js';
import { renderHtml } from '../src/report/html.js';
import type { EvalReport } from '../src/types.js';

const score = (graded: number) => ({
  accuracy: 1,
  correct: graded,
  partial: 0,
  incorrect: 0,
  hallucinations: 0,
  graded,
  unanswerable: 0,
});

const report = (graded: number, requested: number): EvalReport => ({
  schemaVersion: 1,
  site: { url: 'https://e.com', title: 'Example' },
  generatedAt: '2026-07-26T00:00:00.000Z',
  target: { model: 'test-model' },
  groundingSource: 'llms-full.txt',
  groundingMode: 'full-context',
  scores: { cold: score(graded), grounded: score(graded), delta: 0.5 },
  questions: [],
  warnings: [],
  config: { maxQuestions: requested, maxPages: 5, questionModel: 'q', judgeModel: 'j' },
});

describe('isLowConfidence', () => {
  it('is true below the threshold', () => {
    expect(isLowConfidence(report(LOW_CONFIDENCE_GRADED - 1, 8))).toBe(true);
  });

  it('is false at the threshold', () => {
    expect(isLowConfidence(report(LOW_CONFIDENCE_GRADED, 8))).toBe(false);
  });

  it('uses the weaker condition — a delta is only as good as its weaker side', () => {
    const r = report(10, 10);
    r.scores.cold = score(2);
    expect(isLowConfidence(r)).toBe(true);
  });
});

describe('renderMarkdown low-confidence note', () => {
  it('names the graded count and the requested count', () => {
    const md = renderMarkdown(report(2, 8));
    expect(md).toContain('Low confidence');
    expect(md).toContain('only 2 of 8 requested');
    expect(md).toContain('indicative, not measured');
  });

  it('shows a Graded column in the headline table', () => {
    expect(renderMarkdown(report(2, 8))).toContain('| Condition | Accuracy | Graded |');
  });

  it('omits the note when enough questions were graded', () => {
    expect(renderMarkdown(report(8, 8))).not.toContain('Low confidence');
  });
});

describe('renderHtml low-confidence banner', () => {
  it('renders the banner below the threshold', () => {
    const html = renderHtml(report(2, 8));
    expect(html).toContain('Low confidence');
    expect(html).toContain('only 2 of 8 requested');
  });

  it('omits the banner above the threshold', () => {
    expect(renderHtml(report(8, 8))).not.toContain('Low confidence');
  });
});

describe('renderBadge low-confidence suffix', () => {
  it('suffixes the value with ? below the threshold', () => {
    expect(renderBadge(report(2, 8))).toContain('100%?');
  });

  it('leaves the value clean above the threshold', () => {
    const svg = renderBadge(report(8, 8));
    expect(svg).toContain('100%');
    expect(svg).not.toContain('100%?');
  });
});
