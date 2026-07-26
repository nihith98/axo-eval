import { describe, expect, it } from 'vitest';
import { planChunkBudget } from '../src/pipeline/questions/derive.js';

describe('planChunkBudget', () => {
  it('derives an oversupply of chunks from the question target', () => {
    // 8 questions * 1.5 margin = 12 chunks, spread over 5 pages = 3 per page.
    const plan = planChunkBudget(8, 5, {});
    expect(plan.maxChunks).toBe(12);
    expect(plan.maxChunksPerPage).toBe(3);
    expect(plan.warnings).toEqual([]);
  });

  it('always allows at least one chunk per page', () => {
    // 2 questions -> 3 chunks over 10 pages would round to 0 per page.
    const plan = planChunkBudget(2, 10, {});
    expect(plan.maxChunksPerPage).toBe(1);
  });

  it('honors an explicit maxChunks override', () => {
    const plan = planChunkBudget(8, 5, { maxChunks: 20 });
    expect(plan.maxChunks).toBe(20);
  });

  it('warns when an explicit maxChunks makes the target unreachable', () => {
    const plan = planChunkBudget(8, 5, { maxChunks: 5 });
    expect(plan.maxChunks).toBe(5);
    expect(plan.warnings).toHaveLength(1);
    expect(plan.warnings[0]).toContain('--max-chunks 5');
    expect(plan.warnings[0]).toContain('below the 8 requested');
  });

  it('warns when an explicit chunks-per-page makes the target unreachable', () => {
    // 1 chunk from each of 5 pages = 5 chunks, below the 8 requested.
    const plan = planChunkBudget(8, 5, { maxChunksPerPage: 1 });
    expect(plan.maxChunksPerPage).toBe(1);
    expect(plan.warnings).toHaveLength(1);
    expect(plan.warnings[0]).toContain('--chunks-per-page 1');
    expect(plan.warnings[0]).toContain('below the 8 requested');
  });

  it('does not warn when explicit overrides still reach the target', () => {
    const plan = planChunkBudget(4, 2, { maxChunks: 10, maxChunksPerPage: 5 });
    expect(plan.warnings).toEqual([]);
  });

  it('handles a single-page site without dividing by zero', () => {
    const plan = planChunkBudget(6, 1, {});
    expect(plan.maxChunks).toBe(9);
    expect(plan.maxChunksPerPage).toBe(9);
  });
});
