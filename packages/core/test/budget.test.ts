import { describe, expect, it } from 'vitest';
import { estimateTokens, planCompletion } from '../src/pipeline/budget.js';

describe('estimateTokens (D9)', () => {
  it('approximates ~4 chars per token', () => {
    expect(estimateTokens(400)).toBe(100);
    expect(estimateTokens(0)).toBe(0);
  });
});

describe('planCompletion (D9 — budget max_tokens against the context window)', () => {
  it('returns the desired budget unchanged when the window is unknown', () => {
    expect(planCompletion(999_999, 4096)).toEqual({ maxTokens: 4096, promptOverflow: false });
  });

  it('never requests the whole window as completion — the run-04 empty-output bug', () => {
    // Desired 4096 tokens in a 4096-token window is impossible: prompt + output
    // can never fit, so Ollama returned nothing. A budget must leave room.
    const p = planCompletion(40, 4096, 4096);
    expect(p.maxTokens).toBeLessThan(4096);
    expect(p.maxTokens).toBeGreaterThanOrEqual(256);
  });

  it('shrinks the completion to the room the prompt leaves', () => {
    const p = planCompletion(4000, 4096, 4096); // ~1000 prompt tokens
    expect(p.maxTokens).toBeLessThan(4096);
    expect(p.maxTokens).toBeGreaterThan(256);
    expect(p.promptOverflow).toBe(false);
  });

  it('flags overflow when the prompt eats most of the window', () => {
    // 14000 chars ≈ 3500 tokens of a 4096 window — the run-04/05 danger zone.
    const p = planCompletion(14_000, 1024, 4096);
    expect(p.promptOverflow).toBe(true);
  });

  it('floors the completion at a usable minimum even under pressure', () => {
    const p = planCompletion(15_000, 1024, 4096);
    expect(p.maxTokens).toBeGreaterThanOrEqual(256);
  });
});
