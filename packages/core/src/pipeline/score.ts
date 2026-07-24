import type { AnswerResult, ConditionScore } from '../types.js';
import type { DualAnswers } from './runner.js';

/** Pure scoring math: accuracy = (correct + 0.5*partial) / graded. */
export function scoreCondition(answers: AnswerResult[]): ConditionScore {
  let correct = 0;
  let partial = 0;
  let incorrect = 0;
  let hallucinations = 0;
  let unanswerable = 0;

  for (const a of answers) {
    // Unanswerable = the excerpt didn't contain the answer (a bad question); it
    // is not a model miss, so it stays out of the denominator entirely (D10).
    if (a.unanswerable) {
      unanswerable++;
      continue;
    }
    if (a.error || !a.verdict) continue;
    if (a.verdict === 'correct') correct++;
    else if (a.verdict === 'partial') partial++;
    else incorrect++;
    if (a.hallucinated) hallucinations++;
  }

  const graded = correct + partial + incorrect;
  const accuracy = graded === 0 ? 0 : (correct + 0.5 * partial) / graded;
  return { accuracy, correct, partial, incorrect, hallucinations, graded, unanswerable };
}

export function scoreAll(answers: DualAnswers[]): {
  cold: ConditionScore;
  grounded: ConditionScore;
  delta: number;
} {
  const cold = scoreCondition(answers.map((a) => a.cold));
  const grounded = scoreCondition(answers.map((a) => a.grounded));
  return { cold, grounded, delta: grounded.accuracy - cold.accuracy };
}
