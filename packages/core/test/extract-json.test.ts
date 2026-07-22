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

  it('skips bracket-shaped prose before the real JSON array', () => {
    // The live failure: a small model prefaced its JSON with prose containing a
    // markdown link label. First-bracket…last-bracket slicing grabbed
    // "[Dashboard] … ]" and died on the 'D'.
    const output =
      'Sure — questions drawn from the [Dashboard] and [API keys] pages:\n' +
      '[{"question":"What is a webhook?","chunkIndex":0,"quote":"A webhook is an HTTP callback."}]';
    expect(extractJson(output)).toEqual([
      { question: 'What is a webhook?', chunkIndex: 0, quote: 'A webhook is an HTTP callback.' },
    ]);
  });

  it('ignores brackets that appear inside JSON string values', () => {
    const output = 'result: {"note": "see [Dashboard] and use ]weird[ text", "ok": true}';
    expect(extractJson(output)).toEqual({ note: 'see [Dashboard] and use ]weird[ text', ok: true });
  });

  it('skips a non-JSON object-shaped preamble to reach the real object', () => {
    const output = 'Steps {do this} then:\n{"verdict":"correct"}';
    expect(extractJson(output)).toEqual({ verdict: 'correct' });
  });

  it('throws on garbage', () => {
    expect(() => extractJson('no json here')).toThrow();
  });
});
