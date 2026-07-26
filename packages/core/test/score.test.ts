import { describe, expect, it } from 'vitest';
import { scoreCondition } from '../src/pipeline/score.js';
import type { AnswerResult } from '../src/types.js';

const a = (verdict: AnswerResult['verdict'], extra: Partial<AnswerResult> = {}): AnswerResult => ({
  text: 'x',
  verdict,
  ...extra,
});

describe('scoreCondition', () => {
  it('computes accuracy = (correct + 0.5*partial) / graded', () => {
    const score = scoreCondition([a('correct'), a('correct'), a('partial'), a('incorrect')]);
    expect(score.accuracy).toBeCloseTo(2.5 / 4);
    expect(score.correct).toBe(2);
    expect(score.partial).toBe(1);
    expect(score.incorrect).toBe(1);
    expect(score.graded).toBe(4);
  });

  it('excludes errored and ungraded answers from the denominator', () => {
    const score = scoreCondition([
      a('correct'),
      { text: '', error: 'boom' },
      { text: 'ungraded' },
    ]);
    expect(score.graded).toBe(1);
    expect(score.accuracy).toBe(1);
  });

  it('counts hallucinations', () => {
    const score = scoreCondition([a('incorrect', { hallucinated: true }), a('correct')]);
    expect(score.hallucinations).toBe(1);
  });

  it('returns 0 accuracy when nothing was graded', () => {
    expect(scoreCondition([]).accuracy).toBe(0);
  });

  it('excludes unanswerable answers from the denominator and counts them (D10)', () => {
    const score = scoreCondition([
      a('correct'),
      { text: 'x', unanswerable: true },
      a('incorrect'),
    ]);
    expect(score.graded).toBe(2); // the unanswerable one is not scored
    expect(score.accuracy).toBe(0.5);
    expect(score.unanswerable).toBe(1);
  });

  it('omits byCategory when no categories are given (unaffected old callers)', () => {
    const score = scoreCondition([a('correct'), a('incorrect')]);
    expect(score.byCategory).toBeUndefined();
  });

  it('breaks accuracy out per category when categories are given (IMPROVEMENTS.md #1/#2)', () => {
    const score = scoreCondition(
      [a('correct'), a('correct'), a('incorrect'), a('partial')],
      ['direct', 'direct', 'edge-case', 'edge-case'],
    );
    // Overall math is unaffected by adding categories.
    expect(score.correct).toBe(2);
    expect(score.graded).toBe(4);
    expect(score.byCategory?.direct).toEqual({
      accuracy: 1,
      correct: 2,
      partial: 0,
      incorrect: 0,
      hallucinations: 0,
      graded: 2,
      unanswerable: 0,
    });
    expect(score.byCategory?.['edge-case']).toEqual({
      accuracy: 0.25,
      correct: 0,
      partial: 1,
      incorrect: 1,
      hallucinations: 0,
      graded: 2,
      unanswerable: 0,
    });
  });

  it('treats a missing category entry as "direct" (parallel array shorter than answers)', () => {
    const score = scoreCondition([a('correct'), a('correct')], ['direct']);
    expect(score.byCategory?.direct?.graded).toBe(2);
  });
});
