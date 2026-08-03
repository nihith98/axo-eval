import type { LlmClient } from '../llm/client.js';
import { extractJson } from '../llm/client.js';
import { JSON_ONLY_RETRY, VERDICT_RETRY, judgePrompt } from './prompts.js';
import { planCompletion } from './budget.js';
import type { AnswerResult, DerivedQuestion, ProgressCallback, Verdict } from '../types.js';
import type { DualAnswers } from './runner.js';

/** Default judge completion budget when the context window is unconstrained. */
const JUDGE_MAX_TOKENS = 1024;

interface JudgeOutput {
  verdict: string;
  hallucinated: boolean;
  explanation: string;
}

const VALID_VERDICTS = new Set<Verdict>(['correct', 'partial', 'incorrect']);

/**
 * Map a model's raw verdict onto the enum, tolerating case and stray
 * punctuation ("Correct." → correct) that would otherwise be dropped (D10).
 * Returns 'unanswerable' as a distinct signal, or undefined if unmappable.
 */
function normalizeVerdict(raw: unknown): Verdict | 'unanswerable' | undefined {
  const v = String(raw ?? '')
    .toLowerCase()
    .replace(/[^a-z]/g, '');
  if (VALID_VERDICTS.has(v as Verdict)) return v as Verdict;
  if (v === 'unanswerable') return 'unanswerable';
  return undefined;
}

/**
 * Grade every answer against its source passage. The passage is the only
 * ground truth - the judge prompt pins it explicitly. Grading failures set
 * answer.error and exclude the answer from scoring.
 */
export async function judgeAnswers(
  judge: LlmClient,
  questions: DerivedQuestion[],
  answers: DualAnswers[],
  onProgress?: ProgressCallback,
  contextTokens?: number,
  temperature = 0,
  seed?: number,
): Promise<void> {
  const total = questions.length * 2;
  let done = 0;

  for (const [i, q] of questions.entries()) {
    for (const condition of ['cold', 'grounded'] as const) {
      const answer = answers[i][condition];
      done++;
      onProgress?.({
        stage: 'judging',
        message: `Judging ${condition} answer ${i + 1}/${questions.length}`,
        current: done,
        total,
      });
      if (answer.error) continue;
      await gradeOne(judge, q, answer, contextTokens, temperature, seed);
    }
  }
}

async function gradeOne(
  judge: LlmClient,
  q: DerivedQuestion,
  answer: AnswerResult,
  contextTokens?: number,
  temperature = 0,
  seed?: number,
): Promise<void> {
  const prompt = judgePrompt(q.question, answer.text, q.sourcePassage, q.sourceContext, q.category);
  const { maxTokens } = planCompletion(prompt.length, JUDGE_MAX_TOKENS, contextTokens);
  // Corrective for the next attempt. A parse failure needs the JSON-only nudge;
  // an out-of-enum verdict (valid JSON, wrong value — e.g. "interpretive", D10)
  // needs the verdict-specific one instead, or both attempts fail identically.
  let corrective = JSON_ONLY_RETRY;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      // json_mode is deliberately NOT forced here: the live eval
      // (scripts/prompt-eval.mjs) showed it raises the empty-response rate on
      // Ollama-served small models without improving parse success.
      const { text: output } = await judge.complete({
        prompt: attempt === 0 ? prompt : prompt + corrective,
        maxTokens,
        temperature,
        seed,
      });
      const parsed = extractJson<JudgeOutput>(output);
      const verdict = normalizeVerdict(parsed.verdict);
      if (!verdict) {
        corrective = VERDICT_RETRY;
        throw new Error(`Invalid verdict: ${String(parsed.verdict)}`);
      }
      if (verdict === 'unanswerable') {
        // The excerpt doesn't answer the question — a bad question, not a bad
        // answer. Flag it so scoring drops it instead of counting a false miss.
        answer.unanswerable = true;
        answer.explanation = String(parsed.explanation ?? '');
        return;
      }
      answer.verdict = verdict;
      answer.hallucinated = Boolean(parsed.hallucinated);
      answer.explanation = String(parsed.explanation ?? '');
      return;
    } catch (err) {
      if (attempt === 1) answer.error = `Judging failed: ${(err as Error).message}`;
    }
  }
}
