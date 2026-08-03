import type { LlmClient } from '../llm/client.js';
import { COLD_SYSTEM, groundedSystem } from './prompts.js';
import { planCompletion } from './budget.js';
import type { AnswerResult, DerivedQuestion, ProgressCallback } from '../types.js';

export interface DualAnswers {
  cold: AnswerResult;
  grounded: AnswerResult;
}

/** Default answer completion budget when the context window is unconstrained. */
const ANSWER_MAX_TOKENS = 1024;
/**
 * Answers shorter than this are treated as degenerate output (D10) — a
 * truncated stub like "The" rather than a real attempt. run-01 Q8's grounded
 * answer was literally "The" and was scored as a genuine incorrect; an infra
 * artifact must not count against the model.
 */
const MIN_ANSWER_CHARS = 15;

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
  contextTokens?: number,
  temperature?: number,
  seed?: number,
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
      ask(target, COLD_SYSTEM, q.question, contextTokens, temperature, seed),
      ask(target, groundedSys, q.question, contextTokens, temperature, seed),
    ]);
    results.push({ cold, grounded });
  }
  return results;
}

async function ask(
  target: LlmClient,
  system: string,
  question: string,
  contextTokens?: number,
  temperature?: number,
  seed?: number,
): Promise<AnswerResult> {
  // Budget the completion so a large grounding doc + the answer fit the window
  // (D9) — otherwise a grounded answer is silently truncated on a tight model.
  const { maxTokens } = planCompletion(system.length + question.length, ANSWER_MAX_TOKENS, contextTokens);
  // Retry once on a degenerate stub, then exclude it from scoring (D10).
  let last = '';
  for (let attempt = 0; attempt < 2; attempt++) {
    let text: string;
    try {
      text = (await target.complete({ system, prompt: question, maxTokens, temperature, seed })).text.trim();
    } catch (err) {
      return { text: '', error: `Answer failed: ${(err as Error).message}` };
    }
    if (text.length >= MIN_ANSWER_CHARS) return { text };
    last = text;
  }
  return {
    text: last,
    error: `Answer failed: model returned a degenerate ${last.length}-char answer${last ? ` ("${last}")` : ''}`,
  };
}
