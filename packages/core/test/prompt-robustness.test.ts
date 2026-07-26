import { describe, expect, it } from 'vitest';
import { deriveQuestions } from '../src/pipeline/questions/index.js';
import { judgeAnswers } from '../src/pipeline/judge.js';
import { runDualConditions } from '../src/pipeline/runner.js';
import { QUESTION_PROMPT_MARKER } from '../src/pipeline/prompts.js';
import type { LlmClient } from '../src/llm/client.js';
import type { DerivedQuestion, IngestedPage } from '../src/types.js';
import type { DualAnswers } from '../src/pipeline/runner.js';

/**
 * Prompt/parse robustness eval.
 *
 * This is the CI-safe counterpart to scripts/prompt-eval.mjs (which measures
 * the same thing against a live gemma endpoint). Rather than calling a model,
 * it replays the ways small/instruction-weak local models deviate from strict
 * JSON — markdown fences, prose preambles, bracket-shaped labels in that prose,
 * trailing chatter, wrapper objects, and a first reply that is pure prose — and
 * asserts the generation and judge pipelines recover valid, schema-correct
 * output from each. The "score" is the recovery rate across styles; the goal is
 * 100% on recoverable styles and a graceful, explained failure on the rest.
 */

const page = (url: string, text: string): IngestedPage => ({ url, text });

const pages: IngestedPage[] = [
  page('https://e.com/auth', `Authentication details. ${'The x-api-key header is required for every request and keys rotate every 90 days. '.repeat(20)}`),
  page('https://e.com/limits', `Rate limit details. ${'The default rate limit is 120 requests per minute per project for all plans. '.repeat(20)}`),
];

// Canonical, schema-correct payloads the model *should* have returned. The
// quote is verbatim from the limits page and long enough to survive the
// min-quote gate, so a clean parse yields exactly one question.
const QUESTION_OBJ = {
  question: 'What is the default rate limit?',
  chunkIndex: 1,
  quote: 'The default rate limit is 120 requests per minute per project',
};
const QUESTIONS_JSON = JSON.stringify([QUESTION_OBJ]);
const JUDGE_JSON = JSON.stringify({
  verdict: 'correct',
  hallucinated: false,
  explanation: 'Answer matches the key passage.',
});

// The retry corrective (JSON_ONLY_RETRY) contains this phrase; the client uses
// it to tell a first attempt from a corrective second attempt.
const RETRY_MARK = 'could not be parsed';

type Style =
  | 'clean'
  | 'fenced'
  | 'preamble'
  | 'bracket-preamble'
  | 'trailing'
  | 'wrapper'
  | 'prose-then-json';

/** Wrap a canonical JSON payload in the messy envelope a given style produces. */
function wrap(style: Style, json: string, isQuestion: boolean): string {
  switch (style) {
    case 'clean':
      return json;
    case 'fenced':
      return '```json\n' + json + '\n```';
    case 'preamble':
      return `Sure! Here are the results:\n\n${json}`;
    case 'bracket-preamble':
      // Prose that itself contains bracket-shaped markdown labels — the exact
      // shape that crashed naive first-bracket slicing (D2).
      return `Looking at the [Dashboard] and [API keys] sections, here is the JSON:\n${json}`;
    case 'trailing':
      return `${json}\n\nLet me know if you'd like anything adjusted!`;
    case 'wrapper':
      // Only meaningful for the array-returning question role.
      return isQuestion ? JSON.stringify({ questions: [QUESTION_OBJ] }) : json;
    case 'prose-then-json':
      // Handled by the client (prose first, JSON on retry); never reached here.
      return json;
  }
}

function styledClient(style: Style): LlmClient {
  return {
    model: `flaky:${style}`,
    complete: async ({ prompt }) => {
      const isQuestion = prompt.includes(QUESTION_PROMPT_MARKER);
      const isRetry = prompt.includes(RETRY_MARK);
      const payload = isQuestion ? QUESTIONS_JSON : JUDGE_JSON;
      if (style === 'prose-then-json') {
        // First attempt is unparseable prose; the corrective retry complies.
        return { text: isRetry ? payload : "I'm sorry, I can't output JSON right now." };
      }
      return { text: wrap(style, payload, isQuestion) };
    },
  };
}

const RECOVERABLE: Style[] = [
  'clean',
  'fenced',
  'preamble',
  'bracket-preamble',
  'trailing',
  'wrapper',
  'prose-then-json',
];

describe('question derivation is robust to messy model output', () => {
  for (const style of RECOVERABLE) {
    it(`recovers one well-formed question from "${style}" output`, async () => {
      const warnings: string[] = [];
      const questions = await deriveQuestions(styledClient(style), pages, 5, warnings);
      expect(questions).toHaveLength(1);
      expect(questions[0].question).toBe(QUESTION_OBJ.question);
      expect(questions[0].sourceUrl).toBe('https://e.com/limits');
    });
  }

  it('scores 100% recovery across recoverable styles', async () => {
    let recovered = 0;
    for (const style of RECOVERABLE) {
      const questions = await deriveQuestions(styledClient(style), pages, 5, []);
      if (questions.length === 1) recovered++;
    }
    expect(recovered).toBe(RECOVERABLE.length);
  });
});

// One question, both conditions answered — judgeAnswers grades cold + grounded.
function answersFixture(): { questions: DerivedQuestion[]; answers: DualAnswers[] } {
  const questions: DerivedQuestion[] = [
    {
      question: QUESTION_OBJ.question,
      sourceUrl: 'https://e.com/limits',
      sourcePassage: QUESTION_OBJ.quote,
      sourceContext: `Rate limit details. ${QUESTION_OBJ.quote} for all plans.`,
    },
  ];
  const answers: DualAnswers[] = [
    {
      cold: { text: 'The default rate limit is 120 requests per minute.' },
      grounded: { text: 'Per the docs, 120 requests per minute per project.' },
    },
  ];
  return { questions, answers };
}

describe('judging is robust to messy model output (D5)', () => {
  for (const style of RECOVERABLE) {
    it(`grades both answers from "${style}" output with no error`, async () => {
      const { questions, answers } = answersFixture();
      await judgeAnswers(styledClient(style), questions, answers);
      for (const condition of ['cold', 'grounded'] as const) {
        expect(answers[0][condition].error).toBeUndefined();
        expect(answers[0][condition].verdict).toBe('correct');
      }
    });
  }

  it('scores 100% grading recovery across recoverable styles', async () => {
    let graded = 0;
    let total = 0;
    for (const style of RECOVERABLE) {
      const { questions, answers } = answersFixture();
      await judgeAnswers(styledClient(style), questions, answers);
      for (const condition of ['cold', 'grounded'] as const) {
        total++;
        if (!answers[0][condition].error && answers[0][condition].verdict) graded++;
      }
    }
    expect(graded).toBe(total);
  });
});

describe('answer budgeting respects the context window (D9)', () => {
  it('sizes the answer completion to fit a small window', async () => {
    const captured: number[] = [];
    const target: LlmClient = {
      model: 'stub',
      complete: async ({ maxTokens }) => {
        captured.push(maxTokens ?? -1);
        return { text: 'an answer that comfortably clears the degenerate-answer floor' };
      },
    };
    const { questions } = answersFixture();
    const grounding = ['x'.repeat(13000)]; // ~3250-token grounding doc
    await runDualConditions(target, questions, grounding, undefined, 4096);
    // The grounded call's big prompt must shrink its completion below the 1024
    // default so prompt + output fit the 4096 window.
    expect(captured.length).toBe(2);
    const groundedMax = Math.min(...captured);
    expect(groundedMax).toBeGreaterThanOrEqual(256);
    expect(groundedMax).toBeLessThan(1024);
  });
});

describe('unrecoverable output fails gracefully, not silently', () => {
  // A model that proses on BOTH attempts: no crash, no questions, and a warning
  // that names the parse failure (so the run doesn't hard-fail opaquely).
  function proseAlwaysClient(): LlmClient {
    return { model: 'prose-always', complete: async () => ({ text: 'I cannot produce JSON. Sorry!' }) };
  }

  it('derivation returns nothing and records why', async () => {
    const warnings: string[] = [];
    const questions = await deriveQuestions(proseAlwaysClient(), pages, 5, warnings);
    expect(questions).toHaveLength(0);
    expect(warnings.some((w) => w.startsWith('Question derivation failed'))).toBe(true);
  });

  it('judging sets answer.error instead of leaving a phantom verdict', async () => {
    const { questions, answers } = answersFixture();
    await judgeAnswers(proseAlwaysClient(), questions, answers);
    for (const condition of ['cold', 'grounded'] as const) {
      expect(answers[0][condition].verdict).toBeUndefined();
      expect(answers[0][condition].error).toContain('Judging failed');
    }
  });
});
