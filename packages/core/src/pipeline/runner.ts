import type { LlmClient } from '../llm/client.js';
import { COLD_SYSTEM, groundedSystem } from './prompts.js';
import type { AnswerResult, DerivedQuestion, ProgressCallback } from '../types.js';

export interface DualAnswers {
  cold: AnswerResult;
  grounded: AnswerResult;
}

/**
 * Ask each question twice: cold (no context) and grounded (docs in the system
 * prompt). Grounding is supplied per question (`groundingDocs[i]`) so each
 * question can be grounded in the specific page its answer lives on (D6) rather
 * than one shared, arbitrarily-truncated blob. Individual failures degrade to
 * answer.error.
 */
export async function runDualConditions(
  target: LlmClient,
  questions: DerivedQuestion[],
  groundingDocs: string[],
  onProgress?: ProgressCallback,
): Promise<DualAnswers[]> {
  const results: DualAnswers[] = [];

  for (const [i, q] of questions.entries()) {
    onProgress?.({
      stage: 'answers',
      message: `Answering: ${q.question.slice(0, 80)}`,
      current: i + 1,
      total: questions.length,
    });
    const groundedSys = groundedSystem(groundingDocs[i] ?? '');
    const [cold, grounded] = await Promise.all([
      ask(target, COLD_SYSTEM, q.question),
      ask(target, groundedSys, q.question),
    ]);
    results.push({ cold, grounded });
  }
  return results;
}

async function ask(target: LlmClient, system: string, question: string): Promise<AnswerResult> {
  try {
    const text = await target.complete({ system, prompt: question, maxTokens: 1024 });
    return { text };
  } catch (err) {
    return { text: '', error: `Answer failed: ${(err as Error).message}` };
  }
}
