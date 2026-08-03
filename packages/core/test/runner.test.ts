import { describe, expect, it } from 'vitest';
import { runDualConditions } from '../src/pipeline/runner.js';
import type { LlmClient } from '../src/llm/client.js';
import type { DerivedQuestion } from '../src/types.js';

const question = (): DerivedQuestion[] => [
  {
    question: 'What is the rate limit?',
    sourceUrl: 'https://e.com/limits',
    sourcePassage: 'The limit is 120 rpm.',
    sourceContext: 'The limit is 120 rpm for all plans.',
  },
];

describe('degenerate-answer guard (D10)', () => {
  it('errors (excludes from scoring) when the model keeps returning a stub answer', async () => {
    // run-01 Q8 grounded answer was literally "The" — an infra artifact that
    // must not be scored as a genuine incorrect.
    const target: LlmClient = { model: 'stub', complete: async () => ({ text: 'The' }) };
    const results = await runDualConditions(target, question(), ['grounding']);
    expect(results[0].cold.error).toMatch(/degenerate/i);
    expect(results[0].grounded.error).toMatch(/degenerate/i);
  });

  it('accepts the answer when a retry produces a real one', async () => {
    // First call per condition is a stub; the retry is a real answer.
    const seen = new Map<string, number>();
    const target: LlmClient = {
      model: 'stub',
      complete: async ({ system }) => {
        const key = system && system.includes('DOCUMENTATION CONTEXT') ? 'grounded' : 'cold';
        const n = seen.get(key) ?? 0;
        seen.set(key, n + 1);
        return { text: n === 0 ? 'The' : 'The default rate limit is 120 requests per minute.' };
      },
    };
    const results = await runDualConditions(target, question(), ['grounding']);
    expect(results[0].cold.error).toBeUndefined();
    expect(results[0].cold.text).toContain('120 requests per minute');
    expect(results[0].grounded.error).toBeUndefined();
  });
});

describe('target temperature/seed (D11)', () => {
  it('passes the target temperature and seed through to the model', async () => {
    const captured: Array<{ temperature?: number; seed?: number }> = [];
    const target: LlmClient = {
      model: 'stub',
      complete: async ({ temperature, seed }) => {
        captured.push({ temperature, seed });
        return { text: 'A complete answer that is comfortably long enough to keep.' };
      },
    };
    await runDualConditions(target, question(), ['grounding'], undefined, undefined, 0.2, 5);
    expect(captured.length).toBe(2);
    for (const c of captured) {
      expect(c.temperature).toBe(0.2);
      expect(c.seed).toBe(5);
    }
  });

  it('leaves target temperature unset by default (provider default)', async () => {
    const captured: Array<number | undefined> = [];
    const target: LlmClient = {
      model: 'stub',
      complete: async ({ temperature }) => {
        captured.push(temperature);
        return { text: 'A complete answer that is comfortably long enough to keep.' };
      },
    };
    await runDualConditions(target, question(), ['grounding']);
    expect(captured[0]).toBeUndefined();
  });
});
