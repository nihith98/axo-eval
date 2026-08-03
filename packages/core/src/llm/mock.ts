import type { CompleteParams, CompletionResult, LlmClient } from './client.js';
import { SINGLE_QUESTION_MARKER } from '../pipeline/prompts.js';
import { JUDGE_PROMPT_MARKER } from '../pipeline/prompts.js';
import { type QuestionCategory } from '../types.js';

/** Small deterministic string hash for stable pseudo-random behavior. */
function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/**
 * Deterministic mock LLM used for tests and --mock demo runs.
 * Behavior is inferred from the prompt template markers:
 *  - question generation -> emits one question per chunk
 *  - judging -> grades grounded-style answers higher than cold ones
 *  - answering -> grounded answers quote the docs; cold answers guess
 */
export class MockClient implements LlmClient {
  readonly model: string;

  constructor(behavior = 'default') {
    this.model = `mock:${behavior}`;
  }

  async complete(params: CompleteParams): Promise<CompletionResult> {
    const text = this.route(params);
    const truncated =
      this.model === 'mock:truncating' && params.prompt.includes(SINGLE_QUESTION_MARKER);
    return { text, finishReason: truncated ? 'length' : 'stop' };
  }

  private route({ system, prompt }: CompleteParams): string {
    if (prompt.includes(SINGLE_QUESTION_MARKER)) {
      // "bad-questions" behavior simulates a provider that returns
      // unparseable output (tests the error-surfacing path).
      if (this.model === 'mock:bad-questions') {
        return 'I am sorry, I cannot produce JSON right now.';
      }
      // "truncating" simulates a server that cuts the reply at its output cap —
      // the 0.1.5 failure, where a mid-string cut discarded the question set and
      // partial salvage still read as success.
      if (this.model === 'mock:truncating') {
        return this.generateQuestion(prompt).slice(0, 40);
      }
      return this.generateQuestion(prompt);
    }
    if (prompt.includes(JUDGE_PROMPT_MARKER)) {
      return this.judge(prompt);
    }
    return this.answer(prompt, system);
  }

  /** One question per call, quoting the chunk it was given. */
  private generateQuestion(prompt: string): string {
    const body =
      prompt.match(/DOCUMENTATION EXCERPT \(source: [^)]+\):\n([\s\S]*?)\n\nRules:/)?.[1] ?? '';
    const quote = body.trim().split('\n').filter(Boolean).slice(0, 2).join(' ').slice(0, 240);
    const topic = quote.split(/\s+/).slice(0, 5).join(' ');
    // Echo back the category the prompt asked for, the way a compliant model does.
    const category = (prompt.match(/category "([a-z-]+)"/)?.[1] ?? 'direct') as QuestionCategory;
    return JSON.stringify({
      question: `What does the documentation say about "${topic}"?`,
      quote,
      category,
    });
  }

  private answer(prompt: string, system?: string): string {
    const grounded = Boolean(system && system.includes('DOCUMENTATION CONTEXT'));
    if (grounded) {
      // Quote-ish answer: high chance of being judged correct.
      return `According to the documentation: ${prompt.slice(0, 160)}`;
    }
    const h = hash(prompt);
    if (h % 10 < 3) return `I believe the answer relates to: ${prompt.slice(0, 80)}`;
    if (h % 10 < 5) return `It probably supports that feature by default.`;
    return `The product handles this automatically via its built-in FooBar subsystem (v2+).`;
  }

  private judge(prompt: string): string {
    const groundedAnswer = prompt.includes('According to the documentation');
    if (groundedAnswer) {
      // judgePrompt embeds the category name in its non-'direct' unanswerable
      // rule ('This is a "edge-case" question, ...'); 'direct' has no such
      // phrase, so no match means 'direct'. Reusing real prompt content
      // instead of a separate marker keeps this in sync with prompts.ts.
      const category = (prompt.match(/This is a "([a-z-]+)" question/)?.[1] ??
        'direct') as QuestionCategory;
      // Grounded accuracy still beats cold's ~40% baseline for every
      // category (keeps the existing "grounding helps" mock guarantee) but
      // is no longer a flat ~90% regardless of question difficulty — this is
      // the decomposition IMPROVEMENTS.md #1/#2 asked to make visible.
      const THRESHOLDS: Record<QuestionCategory, { correct: number; partial: number }> = {
        direct: { correct: 80, partial: 100 },
        'semantic-stress': { correct: 55, partial: 80 },
        ambiguous: { correct: 65, partial: 85 },
        'edge-case': { correct: 60, partial: 80 },
      };
      const { correct, partial } = THRESHOLDS[category];
      const h = hash(prompt);
      const roll = h % 100;
      const verdict = roll < correct ? 'correct' : roll < partial ? 'partial' : 'incorrect';
      return JSON.stringify({
        verdict,
        hallucinated: verdict === 'incorrect' && category !== 'direct' && h % 3 === 0,
        explanation:
          verdict === 'correct'
            ? 'Answer aligns with the source passage.'
            : verdict === 'partial'
              ? 'Answer partially matches the source passage.'
              : 'Answer does not match the source passage.',
      });
    }
    const h = hash(prompt);
    let verdict: string;
    let hallucinated = false;
    if (h % 10 < 3) verdict = 'correct';
    else if (h % 10 < 5) verdict = 'partial';
    else {
      verdict = 'incorrect';
      hallucinated = h % 2 === 0;
    }
    return JSON.stringify({
      verdict,
      hallucinated,
      explanation: hallucinated
        ? 'Answer invents details not present in the source passage.'
        : 'Answer does not match the source passage.',
    });
  }
}
