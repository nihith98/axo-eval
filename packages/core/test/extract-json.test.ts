import { describe, expect, it } from 'vitest';
import { extractJson } from '../src/llm/client.js';

describe('extractJson', () => {
  it('parses plain JSON', () => {
    expect(extractJson<{ a: number }>('{"a": 1}')).toEqual({ a: 1 });
  });

  it('strips code fences', () => {
    expect(extractJson('```json\n{"verdict": "correct"}\n```')).toEqual({ verdict: 'correct' });
  });

  it('handles surrounding prose', () => {
    expect(extractJson('Here is the result:\n{"x": [1,2]}\nHope that helps!')).toEqual({
      x: [1, 2],
    });
  });

  it('parses arrays', () => {
    expect(extractJson('Sure! [{"q": "hi"}]')).toEqual([{ q: 'hi' }]);
  });

  it('throws on garbage', () => {
    expect(() => extractJson('no json here')).toThrow();
  });
});
