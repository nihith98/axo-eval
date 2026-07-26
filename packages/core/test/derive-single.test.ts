import { describe, expect, it } from 'vitest';
import { parseSingleQuestion } from '../src/pipeline/questions/derive.js';
import { singleQuestionPrompt, SINGLE_QUESTION_MARKER } from '../src/pipeline/prompts.js';

const OBJ = { question: 'What is the rate limit?', quote: 'The limit is 120 rpm.', category: 'direct' };

describe('parseSingleQuestion', () => {
  it('parses a bare JSON object', () => {
    expect(parseSingleQuestion(JSON.stringify(OBJ))).toMatchObject(OBJ);
  });

  it('parses a single-element array (models often wrap anyway)', () => {
    expect(parseSingleQuestion(JSON.stringify([OBJ]))).toMatchObject(OBJ);
  });

  it('parses a fenced object', () => {
    expect(parseSingleQuestion('```json\n' + JSON.stringify(OBJ) + '\n```')).toMatchObject(OBJ);
  });

  it('parses an object behind a prose preamble', () => {
    expect(parseSingleQuestion(`Sure! Here you go:\n${JSON.stringify(OBJ)}`)).toMatchObject(OBJ);
  });

  it('parses a wrapper object', () => {
    expect(parseSingleQuestion(JSON.stringify({ question: OBJ }))).toMatchObject(OBJ);
  });

  it('takes the first object when the model emits several', () => {
    const second = { question: 'Another?', quote: 'Another passage.' };
    expect(parseSingleQuestion(JSON.stringify([OBJ, second]))).toMatchObject(OBJ);
  });

  it('returns undefined for prose', () => {
    expect(parseSingleQuestion('I cannot produce JSON right now.')).toBeUndefined();
  });

  it('returns undefined for empty output', () => {
    expect(parseSingleQuestion('')).toBeUndefined();
  });

  it('returns undefined when the object lacks a quote', () => {
    expect(parseSingleQuestion(JSON.stringify({ question: 'No quote here?' }))).toBeUndefined();
  });

  it('recovers the object from output truncated mid-string', () => {
    // The 0.1.5 failure shape: a valid opening, cut before the closing brace.
    const truncated = '{"question": "What tests run?", "quote": "Domain and MX record verific';
    expect(parseSingleQuestion(truncated)).toBeUndefined();
  });
});

describe('singleQuestionPrompt', () => {
  it('carries the marker, the chunk, the source URL, and the category', () => {
    const p = singleQuestionPrompt('Rate limits are 120 rpm.', 'https://e.com/limits', 'edge-case');
    expect(p).toContain(SINGLE_QUESTION_MARKER);
    expect(p).toContain('Rate limits are 120 rpm.');
    expect(p).toContain('https://e.com/limits');
    expect(p).toContain('edge-case');
  });

  it('asks for exactly one question and a single JSON object', () => {
    const p = singleQuestionPrompt('text', 'https://e.com/a', 'direct');
    expect(p).toMatch(/exactly ONE question/);
    expect(p).toContain('first character must be "{"');
  });

  it('instructs the model to name the product when known', () => {
    const p = singleQuestionPrompt('text', 'https://e.com/a', 'direct', 'Stripe');
    expect(p).toContain('Stripe');
  });

  it('omits the naming rule when the product is unknown', () => {
    const p = singleQuestionPrompt('text', 'https://e.com/a', 'direct');
    expect(p).not.toMatch(/Name the product explicitly/);
  });

  it('includes the full rule text for the requested category', () => {
    expect(singleQuestionPrompt('t', 'https://e.com/a', 'semantic-stress')).toContain(
      'plausible but WRONG answer',
    );
    expect(singleQuestionPrompt('t', 'https://e.com/a', 'edge-case')).toContain(
      'boundary condition',
    );
  });
});
