import { describe, expect, it } from 'vitest';
import { judgeAnswers } from '../src/pipeline/judge.js';
import { judgePrompt, VERDICT_RETRY } from '../src/pipeline/prompts.js';
import type { CompleteParams, LlmClient } from '../src/llm/client.js';
import type { DerivedQuestion } from '../src/types.js';
import type { DualAnswers } from '../src/pipeline/runner.js';

const oneQuestion = (): DerivedQuestion[] => [
  {
    question: 'What is the limit?',
    sourceUrl: 'https://e.com/limits',
    sourcePassage: 'The limit is 120 rpm.',
    sourceContext: 'The limit is 120 rpm for all plans.',
  },
];
const oneAnswer = (): DualAnswers[] => [{ cold: { text: '120 rpm' }, grounded: { text: '120 rpm' } }];

/** Judge stub whose reply depends on the attempt number (per condition). */
function scriptedJudge(replies: string[]): { judge: LlmClient; prompts: string[] } {
  const prompts: string[] = [];
  let calls = 0;
  const judge: LlmClient = {
    model: 'stub',
    complete: async ({ prompt }: CompleteParams) => {
      prompts.push(prompt);
      const r = replies[Math.min(calls, replies.length - 1)];
      calls++;
      return { text: r };
    },
  };
  return { judge, prompts };
}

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
        return { text: JSON.stringify({ verdict: 'correct', hallucinated: false, explanation: 'ok' }) };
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

describe('judge verdict handling (D10)', () => {
  it('normalizes a verdict with stray case/punctuation', async () => {
    const { judge } = scriptedJudge([
      JSON.stringify({ verdict: 'Correct.', hallucinated: false, explanation: 'ok' }),
    ]);
    const answers = oneAnswer();
    await judgeAnswers(judge, oneQuestion(), answers);
    expect(answers[0].cold.error).toBeUndefined();
    expect(answers[0].cold.verdict).toBe('correct');
  });

  it('re-asks with a verdict-specific corrective on an out-of-enum verdict, then grades', async () => {
    // gemma returned verdict "interpretive" (D10); the format was fine, so the
    // corrective must target the verdict value, not JSON formatting.
    const { judge, prompts } = scriptedJudge([
      JSON.stringify({ verdict: 'interpretive', hallucinated: false, explanation: 'hmm' }),
      JSON.stringify({ verdict: 'partial', hallucinated: false, explanation: 'ok' }),
    ]);
    const answers = oneAnswer();
    // Only the cold answer, so we can read the two attempts in order.
    answers[0] = { cold: { text: '120 rpm' }, grounded: { text: '', error: 'skip' } };
    await judgeAnswers(judge, oneQuestion(), answers);
    expect(answers[0].cold.error).toBeUndefined();
    expect(answers[0].cold.verdict).toBe('partial');
    expect(prompts[1]).toContain(VERDICT_RETRY);
  });

  it('marks an answer unanswerable (excluded from scoring) rather than grading it', async () => {
    const { judge } = scriptedJudge([
      JSON.stringify({ verdict: 'unanswerable', hallucinated: false, explanation: 'excerpt has no rule' }),
    ]);
    const answers = oneAnswer();
    await judgeAnswers(judge, oneQuestion(), answers);
    expect(answers[0].cold.unanswerable).toBe(true);
    expect(answers[0].cold.verdict).toBeUndefined();
    expect(answers[0].cold.error).toBeUndefined();
  });
});

describe('judge determinism (D11)', () => {
  it('grades at temperature 0 by default, honoring an override', async () => {
    const captured: Array<number | undefined> = [];
    const judge: LlmClient = {
      model: 'stub',
      complete: async ({ temperature }: CompleteParams) => {
        captured.push(temperature);
        return { text: JSON.stringify({ verdict: 'correct', hallucinated: false, explanation: 'ok' }) };
      },
    };
    await judgeAnswers(judge, oneQuestion(), oneAnswer());
    expect(captured[0]).toBe(0);
    captured.length = 0;
    await judgeAnswers(judge, oneQuestion(), oneAnswer(), undefined, undefined, 0.3, 9);
    expect(captured[0]).toBe(0.3);
  });
});

describe('judgePrompt offers an unanswerable escape (D10)', () => {
  it('lists unanswerable as an allowed verdict', () => {
    const p = judgePrompt('q?', 'an answer', 'passage');
    expect(p.toLowerCase()).toContain('unanswerable');
  });
});

describe('judgePrompt scopes unanswerable by category', () => {
  it('defaults to the direct/bad-question framing when no category is given', () => {
    const p = judgePrompt('q?', 'an answer', 'passage');
    expect(p).toContain('does not actually contain the answer to the question');
  });

  it('keeps the direct framing for an explicit "direct" category', () => {
    const p = judgePrompt('q?', 'an answer', 'passage', undefined, 'direct');
    expect(p).toContain('does not actually contain the answer to the question');
  });

  // The load-bearing fix: without this, semantic-stress/ambiguous/edge-case
  // questions collapse to "unanswerable" whenever the excerpt doesn't
  // explicitly confirm the asked detail, get dropped from the denominator by
  // scoreCondition, and grounded accuracy stays ~100% — the exact symptom
  // the category work exists to fix, just with more machinery behind it.
  for (const category of ['semantic-stress', 'ambiguous', 'edge-case'] as const) {
    it(`makes "docs don't specify" gradeable instead of unanswerable for "${category}"`, () => {
      const p = judgePrompt('q?', 'an answer', 'passage', undefined, category);
      expect(p).toContain(`This is a "${category}" question`);
      expect(p).toMatch(/silence is gradeable, NOT unanswerable/);
      expect(p).not.toContain('does not actually contain the answer to the question');
    });
  }
});

describe('judgeAnswers threads question category into the judge prompt', () => {
  it('passes the category through so grading uses the right unanswerable rule', async () => {
    const captured: string[] = [];
    const judge: LlmClient = {
      model: 'stub',
      complete: async ({ prompt }: CompleteParams) => {
        captured.push(prompt);
        return { text: JSON.stringify({ verdict: 'correct', hallucinated: false, explanation: 'ok' }) };
      },
    };
    const questions: DerivedQuestion[] = [
      {
        question: 'What happens at the boundary?',
        sourceUrl: 'https://e.com/limits',
        sourcePassage: 'The limit is 120 rpm.',
        category: 'edge-case',
      },
    ];
    await judgeAnswers(judge, questions, oneAnswer());
    expect(captured[0]).toContain('This is a "edge-case" question');
  });
});
