import { describe, expect, it } from 'vitest';
import { judgeAnswers } from '../src/pipeline/judge.js';
import { judgePrompt } from '../src/pipeline/prompts.js';
import type { CompleteParams, LlmClient } from '../src/llm/client.js';
import type { DerivedQuestion } from '../src/types.js';
import type { DualAnswers } from '../src/pipeline/runner.js';

describe('judgePrompt rubric', () => {
  const prompt = judgePrompt('q?', 'an answer', 'the key passage', 'the full excerpt context');

  it('includes both the key passage and the wider source excerpt', () => {
    expect(prompt).toContain('the key passage');
    expect(prompt).toContain('the full excerpt context');
  });

  it('tells the judge not to punish detail that merely goes beyond the excerpt', () => {
    expect(prompt).toMatch(/does NOT .*(make|mean)/i);
    expect(prompt).toMatch(/merely because/i);
  });

  it('falls back to the passage when no wider context exists', () => {
    const p = judgePrompt('q?', 'an answer', 'only passage');
    expect(p).toContain('only passage');
  });
});

describe('judgeAnswers', () => {
  it('sends the full chunk context to the judge, not just the short passage', async () => {
    const captured: string[] = [];
    const judge: LlmClient = {
      model: 'stub',
      complete: async ({ prompt }: CompleteParams) => {
        captured.push(prompt);
        return JSON.stringify({ verdict: 'correct', hallucinated: false, explanation: 'ok' });
      },
    };
    const questions: DerivedQuestion[] = [
      {
        question: 'What is the limit?',
        sourceUrl: 'https://e.com/limits',
        sourcePassage: 'The limit is 120 rpm.',
        sourceContext: 'FULL-CHUNK-CONTEXT with much more surrounding documentation text.',
      },
    ];
    const answers: DualAnswers[] = [{ cold: { text: '120 rpm' }, grounded: { text: '120 rpm' } }];
    await judgeAnswers(judge, questions, answers);
    expect(captured).toHaveLength(2);
    expect(captured[0]).toContain('FULL-CHUNK-CONTEXT');
    expect(answers[0].cold.verdict).toBe('correct');
  });
});
