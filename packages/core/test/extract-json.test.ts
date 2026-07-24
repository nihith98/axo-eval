import { describe, expect, it } from 'vitest';
import { extractJson, extractJsonObjects, repairJsonDelimiters } from '../src/llm/client.js';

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

describe('repairJsonDelimiters (D8 — smart quotes used as JSON delimiters)', () => {
  it('fixes a closing curly quote that stands where a JSON string should end', () => {
    const broken = '{"question": "What are the fees?”, "chunkIndex": 4}';
    expect(() => JSON.parse(broken)).toThrow();
    expect(JSON.parse(repairJsonDelimiters(broken))).toEqual({
      question: 'What are the fees?',
      chunkIndex: 4,
    });
  });

  it('fixes an opening curly quote that stands where a JSON string should begin', () => {
    const broken = '{"quote": “the value here”}';
    // repair the *opening* delimiter; the close is handled by the closing rule.
    expect(JSON.parse(repairJsonDelimiters(broken))).toEqual({ quote: 'the value here' });
  });

  it('leaves curly quotes inside string content untouched', () => {
    // A curly quote mid-sentence (not adjacent to a JSON delimiter) is real text.
    const clean = '{"quote": "He said “hello” to everyone"}';
    expect(JSON.parse(repairJsonDelimiters(clean))).toEqual({ quote: 'He said “hello” to everyone' });
  });
});

describe('extractJsonObjects (D8 — harvest every recoverable object)', () => {
  it('harvests every object from a well-formed array', () => {
    const out = extractJsonObjects('[{"a":1},{"a":2},{"a":3}]');
    expect(out).toEqual([{ a: 1 }, { a: 2 }, { a: 3 }]);
  });

  it('harvests all objects from small-model concatenated arrays', () => {
    // gemma emitted `[{o1}]\n,{o2}]\n,{o3}]` — first-value extraction keeps only o1.
    const out = extractJsonObjects('[{"a":1}]\n,{"a":2}]\n,{"a":3}]');
    expect(out).toEqual([{ a: 1 }, { a: 2 }, { a: 3 }]);
  });

  it('recovers the complete objects from a truncated array, skipping the cut-off tail', () => {
    const out = extractJsonObjects('[{"a":1},{"a":2},{"a":3');
    expect(out).toEqual([{ a: 1 }, { a: 2 }]);
  });

  it('drops only the object corrupted by a smart quote, keeping the rest', () => {
    // Middle object closes a string with ” instead of "; per-object repair recovers it.
    const out = extractJsonObjects('[{"a":1},{"a":"x”,"b":2},{"a":3}]');
    expect(out).toEqual([{ a: 1 }, { a: 'x', b: 2 }, { a: 3 }]);
  });

  it('returns the wrapper object as-is (caller unwraps array-valued props)', () => {
    const out = extractJsonObjects('{"questions":[{"a":1}]}');
    expect(out).toEqual([{ questions: [{ a: 1 }] }]);
  });

  it('returns [] on prose with no objects', () => {
    expect(extractJsonObjects('I cannot produce JSON right now.')).toEqual([]);
  });
});
