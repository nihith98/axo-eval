import type { CompleteParams, LlmClient } from './client.js';
import { QUESTION_PROMPT_MARKER } from '../pipeline/prompts.js';
import { JUDGE_PROMPT_MARKER } from '../pipeline/prompts.js';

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

  async complete({ system, prompt }: CompleteParams): Promise<string> {
    if (prompt.includes(QUESTION_PROMPT_MARKER)) {
      // "bad-questions" behavior simulates a provider that returns
      // unparseable output (tests the error-surfacing path).
      if (this.model === 'mock:bad-questions') {
        return 'I am sorry, I cannot produce JSON right now.';
      }
      return this.generateQuestions(prompt);
    }
    if (prompt.includes(JUDGE_PROMPT_MARKER)) {
      return this.judge(prompt);
    }
    return this.answer(prompt, system);
  }

  private generateQuestions(prompt: string): string {
    const chunks = [...prompt.matchAll(/### CHUNK (\d+)[^\n]*\n([\s\S]*?)(?=### CHUNK \d+|$)/g)];
    const questions = chunks.slice(0, 12).map(([, idx, body]) => {
      const quote = body.trim().split('\n').filter(Boolean).slice(0, 2).join(' ').slice(0, 240);
      const topic = quote.split(/\s+/).slice(0, 5).join(' ');
      return {
        question: `What does the documentation say about "${topic}"?`,
        chunkIndex: Number(idx),
        quote,
      };
    });
    return JSON.stringify(questions);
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
      const h = hash(prompt);
      const verdict = h % 10 < 8 ? 'correct' : 'partial';
      return JSON.stringify({
        verdict,
        hallucinated: false,
        explanation: 'Answer aligns with the source passage.',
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
