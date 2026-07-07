import type { LlmClient } from '../llm/client.js';
import { extractJson } from '../llm/client.js';
import { judgePrompt } from './prompts.js';
import type { AnswerResult, DerivedQuestion, ProgressCallback, Verdict } from '../types.js';
import type { DualAnswers } from './runner.js';

interface JudgeOutput {
  verdict: Verdict;
  hallucinated: boolean;
  explanation: string;
}

const VALID_VERDICTS = new Set<Verdict>(['correct', 'partial', 'incorrect']);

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
      await gradeOne(judge, q, answer);
    }
  }
}

async function gradeOne(judge: LlmClient, q: DerivedQuestion, answer: AnswerResult): Promise<void> {
  const prompt = judgePrompt(q.question, answer.text, q.sourcePassage, q.sourceContext);
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const output = await judge.complete({ prompt, maxTokens: 512 });
      const parsed = extractJson<JudgeOutput>(output);
      if (!VALID_VERDICTS.has(parsed.verdict)) {
        throw new Error(`Invalid verdict: ${String(parsed.verdict)}`);
      }
      answer.verdict = parsed.verdict;
      answer.hallucinated = Boolean(parsed.hallucinated);
      answer.explanation = String(parsed.explanation ?? '');
      return;
    } catch (err) {
      if (attempt === 1) answer.error = `Judging failed: ${(err as Error).message}`;
    }
  }
}
