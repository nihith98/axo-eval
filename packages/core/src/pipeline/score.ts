import type { AnswerResult, ConditionScore, DerivedQuestion, QuestionCategory } from '../types.js';
import type { DualAnswers } from './runner.js';

type CoreScore = Omit<ConditionScore, 'byCategory'>;

/** The counting/accuracy math, with no category breakdown attached. */
function scoreCore(answers: AnswerResult[]): CoreScore {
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

/**
 * Pure scoring math: accuracy = (correct + 0.5*partial) / graded. When
 * `categories` is given (parallel to `answers`), also breaks the same score
 * out per question category — this is what makes "direct: 100%, edge-case:
 * 40%" visible instead of one flat number (IMPROVEMENTS.md #1/#2). Omitted
 * entirely when `categories` isn't passed, so existing callers/reports are
 * unaffected.
 */
export function scoreCondition(
  answers: AnswerResult[],
  categories?: (QuestionCategory | undefined)[],
): ConditionScore {
  const base = scoreCore(answers);
  if (!categories) return base;

  const groups = new Map<QuestionCategory, AnswerResult[]>();
  for (const [i, a] of answers.entries()) {
    const cat = categories[i] ?? 'direct';
    (groups.get(cat) ?? groups.set(cat, []).get(cat)!).push(a);
  }
  const byCategory: NonNullable<ConditionScore['byCategory']> = {};
  for (const [cat, group] of groups) byCategory[cat] = scoreCore(group);
  return { ...base, byCategory };
}

export function scoreAll(
  answers: DualAnswers[],
  questions?: DerivedQuestion[],
): {
  cold: ConditionScore;
  grounded: ConditionScore;
  delta: number;
} {
  const categories = questions?.map((q) => q.category);
  const cold = scoreCondition(answers.map((a) => a.cold), categories);
  const grounded = scoreCondition(answers.map((a) => a.grounded), categories);
  return { cold, grounded, delta: grounded.accuracy - cold.accuracy };
}
