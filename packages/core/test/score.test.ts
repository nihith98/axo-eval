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
});
