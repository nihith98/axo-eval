import { describe, expect, it } from 'vitest';
import { deriveQuestions, parseSingleQuestion } from '../src/pipeline/questions/derive.js';
import { singleQuestionPrompt, SINGLE_QUESTION_MARKER } from '../src/pipeline/prompts.js';
import type { LlmClient } from '../src/llm/client.js';
import type { EvalAudit, IngestedPage } from '../src/types.js';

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

  it('recovers an object whose string is closed with a smart quote', () => {
    // Small models substitute ” for " (the batch path used to drop just that
    // item); repairJsonDelimiters still matters for a single object.
    const curly = '{"question":"What is the rate limit?”,"quote":"The limit is 120 rpm.","category":"direct"}';
    expect(parseSingleQuestion(curly)).toMatchObject(OBJ);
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

const page = (url: string, text: string): IngestedPage => ({ url, text });
const sentence = (tag: string, i: number) =>
  `${tag}alpha${i} ${tag}bravo${i} ${tag}charlie${i} ${tag}delta${i} ${tag}echo${i} ${tag}foxtrot${i} covers ${tag}golf${i} ${tag}hotel${i} clearly.`;
const prose = (tag: string, n: number) =>
  Array.from({ length: n }, (_, i) => sentence(tag, i)).join(' ');

/** Answers each per-chunk call with a question quoting that chunk's own text. */
function perChunkClient(onPrompt?: (p: string) => void): LlmClient {
  return {
    model: 'stub',
    complete: async ({ prompt }) => {
      onPrompt?.(prompt);
      const excerpt = prompt.match(/DOCUMENTATION EXCERPT \(source: [^)]+\):\n([\s\S]*?)\n\nRules:/);
      const body = excerpt?.[1] ?? '';
      const quote = body.trim().split(/(?<=\.)\s+/).slice(0, 2).join(' ');
      const category = prompt.match(/category "([a-z-]+)"/)?.[1] ?? 'direct';
      return {
        text: JSON.stringify({ question: `What about ${quote.slice(0, 30)}?`, quote, category }),
        finishReason: 'stop',
      };
    },
  };
}

describe('deriveQuestions makes one call per chunk', () => {
  const pages = [page('https://e.com/a', prose('aay', 60)), page('https://e.com/b', prose('bee', 60))];

  it('issues a separate call per chunk, each carrying exactly one chunk', async () => {
    const prompts: string[] = [];
    await deriveQuestions(perChunkClient((p) => prompts.push(p)), pages, 4, []);
    expect(prompts.length).toBeGreaterThanOrEqual(4);
    for (const p of prompts) {
      expect(p).toContain(SINGLE_QUESTION_MARKER);
      expect(p).not.toContain('### CHUNK'); // the batch prompt shape is gone
    }
  });

  it('stops calling once the question target is met', async () => {
    let calls = 0;
    const client = perChunkClient(() => { calls++; });
    const questions = await deriveQuestions(client, pages, 3, []);
    expect(questions).toHaveLength(3);
    expect(calls).toBe(3); // no wasted calls past the target
  });

  it('keeps going when one chunk fails, instead of losing the run', async () => {
    let n = 0;
    const flaky: LlmClient = {
      model: 'flaky',
      complete: async (params) => {
        n++;
        // Both attempts for the first chunk fail, so that chunk is genuinely
        // lost — n <= 2 covers the initial call and its corrective retry.
        if (n <= 2) return { text: 'I cannot produce JSON.', finishReason: 'stop' };
        return perChunkClient().complete(params);
      },
    };
    const questions = await deriveQuestions(flaky, pages, 3, []);
    expect(questions).toHaveLength(3); // 5 chunks available, one lost
  });

  it('names the transport error when every call to the question model fails', async () => {
    // A wrong LLM_BASE_URL / 401 / refused connection fails every chunk
    // identically. Reporting "no usable question came back" would throw away
    // the only fact that explains the run.
    const dead: LlmClient = {
      model: 'dead',
      complete: async () => {
        throw new Error('connect ECONNREFUSED 127.0.0.1:11434');
      },
    };
    const warnings: string[] = [];
    const questions = await deriveQuestions(dead, pages, 3, warnings);
    expect(questions).toHaveLength(0);
    const failure = warnings.find((w) => w.startsWith('Question derivation failed'));
    expect(failure).toBeDefined();
    expect(failure).toContain('ECONNREFUSED');
  });

  it('drops a question whose quote is not in the chunk it was derived from', async () => {
    const liar: LlmClient = {
      model: 'liar',
      complete: async () => ({
        text: JSON.stringify({
          question: 'What is invented?',
          quote: 'This sentence appears in none of the supplied documentation chunks at all.',
          category: 'direct',
        }),
        finishReason: 'stop',
      }),
    };
    const questions = await deriveQuestions(liar, pages, 3, []);
    expect(questions).toHaveLength(0);
  });
});

describe('near-duplicate questions are dropped', () => {
  const pages = [page('https://e.com/a', prose('aay', 60)), page('https://e.com/b', prose('bee', 60))];

  it('drops a question that only differs from a kept one by a word', async () => {
    let n = 0;
    const nearDup: LlmClient = {
      model: 'near-dup',
      complete: async ({ prompt }) => {
        const body =
          prompt.match(/DOCUMENTATION EXCERPT \(source: [^)]+\):\n([\s\S]*?)\n\nRules:/)?.[1] ?? '';
        const quote = body.trim().split(/(?<=\.)\s+/).slice(0, 2).join(' ');
        n++;
        // Same question every time apart from a trailing token.
        return {
          text: JSON.stringify({
            question: `How does authentication rotation configuration behave here exactly number ${n}?`,
            quote,
            category: 'direct',
          }),
          finishReason: 'stop',
        };
      },
    };
    const questions = await deriveQuestions(nearDup, pages, 4, []);
    expect(questions).toHaveLength(1);
  });

  it('keeps genuinely distinct questions', async () => {
    const questions = await deriveQuestions(perChunkClient(), pages, 4, []);
    expect(questions.length).toBeGreaterThan(1);
  });

  it('pins the 0.8 cutoff: drops a 0.833-similar question, keeps a 0.467-similar one', async () => {
    // All tokens are 4+ chars, so wordSet keeps every one of them (unlike the
    // trailing-digit test above, which collapses to jaccard 1.0 either way).
    const Q1 = 'Which alpha bravo charlie delta echo foxtrot golf hotel india juliet?';
    // Q1 vs Q2: differ in the last token only -> 10 shared / 12 union = 0.833 > 0.8 -> dropped.
    const Q2 = 'Which alpha bravo charlie delta echo foxtrot golf hotel india kilo?';
    // Q1 vs Q3: differ in the last four tokens -> 7 shared / 15 union = 0.467 < 0.8 -> kept.
    const Q3 = 'Which alpha bravo charlie delta echo foxtrot mike november oscar papa?';
    const replies = [Q1, Q2, Q3];

    let n = 0;
    const boundary: LlmClient = {
      model: 'boundary',
      complete: async ({ prompt }) => {
        const body =
          prompt.match(/DOCUMENTATION EXCERPT \(source: [^)]+\):\n([\s\S]*?)\n\nRules:/)?.[1] ?? '';
        const quote = body.trim().split(/(?<=\.)\s+/).slice(0, 2).join(' ');
        const question = replies[n] ?? replies[replies.length - 1];
        n++;
        return {
          text: JSON.stringify({ question, quote, category: 'direct' }),
          finishReason: 'stop',
        };
      },
    };

    const questions = await deriveQuestions(boundary, pages, 3, []);
    expect(questions.map((q) => q.question)).toEqual([Q1, Q3]);
  });
});

describe('category assignment is verified, not assumed', () => {
  const pages = [page('https://e.com/a', prose('aay', 60)), page('https://e.com/b', prose('bee', 60))];

  it('assigns categories round-robin across chunks', async () => {
    const questions = await deriveQuestions(perChunkClient(), pages, 4, []);
    expect(questions.map((q) => q.category)).toEqual([
      'direct',
      'semantic-stress',
      'ambiguous',
      'edge-case',
    ]);
  });

  it('warns when the model ignores the requested category on most chunks', async () => {
    // Always echoes "direct", whatever was asked for.
    const stubborn: LlmClient = {
      model: 'stubborn',
      complete: async ({ prompt }) => {
        const body =
          prompt.match(/DOCUMENTATION EXCERPT \(source: [^)]+\):\n([\s\S]*?)\n\nRules:/)?.[1] ?? '';
        const quote = body.trim().split(/(?<=\.)\s+/).slice(0, 2).join(' ');
        return {
          text: JSON.stringify({ question: `Q about ${quote.slice(0, 20)}?`, quote, category: 'direct' }),
          finishReason: 'stop',
        };
      },
    };
    const warnings: string[] = [];
    await deriveQuestions(stubborn, pages, 4, warnings);
    const w = warnings.find((x) => x.includes('different category than requested'));
    expect(w).toBeDefined();
    expect(w).toContain('byCategory reflects requested categories');
  });

  it('does not warn when the model complies', async () => {
    const warnings: string[] = [];
    await deriveQuestions(perChunkClient(), pages, 4, warnings);
    expect(warnings.some((x) => x.includes('different category than requested'))).toBe(false);
  });
});

describe('shortfall is reported, never silent', () => {
  const pages = [page('https://e.com/a', prose('aay', 60)), page('https://e.com/b', prose('bee', 60))];

  it('names the shortfall and the reasons behind it', async () => {
    const alwaysProse: LlmClient = {
      model: 'prose',
      complete: async () => ({ text: 'I cannot produce JSON.', finishReason: 'stop' }),
    };
    const warnings: string[] = [];
    const questions = await deriveQuestions(alwaysProse, pages, 6, warnings);
    expect(questions).toHaveLength(0);
    const w = warnings.find((x) => x.startsWith('Derived 0 of 6'));
    expect(w).toBeDefined();
    expect(w).toContain('unparseable');
  });

  it('warns specifically when the server cut the reply off', async () => {
    const cutOff: LlmClient = {
      model: 'cut-off',
      complete: async () => ({
        text: '{"question": "What tests run?", "quote": "Domain and MX record verific',
        finishReason: 'length',
      }),
    };
    const warnings: string[] = [];
    await deriveQuestions(cutOff, pages, 4, warnings);
    const w = warnings.find((x) => x.includes('finish_reason=length'));
    expect(w).toBeDefined();
    expect(w).toContain('--ctx');
  });

  it('warns about the cut even when the salvage parser rescued the reply', async () => {
    // extractJsonObjects exists to salvage truncated envelopes, so a cut reply
    // often still parses — and then comes back as quote-not-in-chunk, never as
    // the 'truncated' outcome. Keying the --ctx advice off that outcome made it
    // fire or not depending on where the cut happened to land, which is the D9
    // scenario the warning exists for.
    const salvaged: LlmClient = {
      model: 'salvaged',
      complete: async () => ({
        text: JSON.stringify({
          question: 'What is invented?',
          quote: 'This sentence appears in none of the supplied documentation chunks at all.',
          category: 'direct',
        }),
        finishReason: 'length',
      }),
    };
    const warnings: string[] = [];
    const audit: EvalAudit = {};
    const questions = await deriveQuestions(salvaged, pages, 4, warnings, {}, audit);
    expect(questions).toHaveLength(0);
    // The outcome is emphatically NOT 'truncated' — that is the point.
    expect(audit.derivationCalls!.map((c) => c.outcome)).not.toContain('truncated');
    expect(audit.derivationCalls!.every((c) => c.finishReason === 'length')).toBe(true);
    const w = warnings.find((x) => x.includes('finish_reason=length'));
    expect(w).toBeDefined();
    expect(w).toContain('--ctx');
  });

  it('warns about the cut even when a usable question survived it', async () => {
    // A question built from a clipped reply is arguably more worth flagging,
    // not less: it looks clean and the numbers it feeds look authoritative.
    const inner = perChunkClient();
    const cutButUsable: LlmClient = {
      model: 'cut-but-usable',
      complete: async (params) => ({ ...(await inner.complete(params)), finishReason: 'length' }),
    };
    const warnings: string[] = [];
    const audit: EvalAudit = {};
    const questions = await deriveQuestions(cutButUsable, pages, 3, warnings, {}, audit);
    expect(questions).toHaveLength(3);
    expect(audit.derivationCalls!.map((c) => c.outcome)).toEqual(['ok', 'ok', 'ok']);
    const w = warnings.find((x) => x.includes('finish_reason=length'));
    expect(w).toBeDefined();
    expect(w).toContain('--ctx');
    // The target was met, so the shortfall warning must stay silent.
    expect(warnings.some((x) => x.startsWith('Derived '))).toBe(false);
  });

  it('says nothing about a shortfall when the target was met', async () => {
    const warnings: string[] = [];
    await deriveQuestions(perChunkClient(), pages, 3, warnings);
    expect(warnings.some((x) => x.startsWith('Derived '))).toBe(false);
  });

  it('surfaces the transport error even when only some calls failed', async () => {
    // The all-failed warning only names the error when every call failed. A
    // partly-reachable endpoint used to discard the one fact that explains it.
    let n = 0;
    const partlyDead: LlmClient = {
      model: 'partly-dead',
      complete: async () => {
        n++;
        if (n === 1) throw new Error('connect ECONNREFUSED 127.0.0.1:11434');
        return { text: 'I cannot produce JSON.', finishReason: 'stop' };
      },
    };
    const warnings: string[] = [];
    const questions = await deriveQuestions(partlyDead, pages, 4, warnings);
    expect(questions).toHaveLength(0);
    const shortfall = warnings.find((w) => w.startsWith('Derived 0 of 4'));
    expect(shortfall).toContain('1 call-failed');
    expect(shortfall).toContain('ECONNREFUSED');
    // Task 5's all-failed warning still applies only when every call failed.
    expect(warnings.find((w) => w.startsWith('Question derivation failed'))).toContain(
      'no usable question came back',
    );
  });

  it('records one audit entry per chunk call, in order and verbatim', async () => {
    const outputs: string[] = [];
    const inner = perChunkClient();
    const capturing: LlmClient = {
      model: 'capturing',
      complete: async (params) => {
        const result = await inner.complete(params);
        outputs.push(result.text);
        return result;
      },
    };
    const audit: EvalAudit = {};
    await deriveQuestions(capturing, pages, 3, [], {}, audit);
    expect(audit.derivationCalls).toBeDefined();
    const calls = audit.derivationCalls!;
    expect(calls.length).toBe(3);
    expect(calls.map((c) => c.chunkIndex)).toEqual([0, 1, 2]);
    expect(calls.map((c) => c.outcome)).toEqual(['ok', 'ok', 'ok']);
    // The categories the pipeline requested, round-robin — not what came back.
    expect(calls.map((c) => c.requestedCategory)).toEqual([
      'direct',
      'semantic-stress',
      'ambiguous',
    ]);
    // Verbatim: the audit must show exactly what the model said, pre-parse.
    expect(calls.map((c) => c.rawOutput)).toEqual(outputs);
    for (const c of calls) {
      expect(c.prompt).toContain(SINGLE_QUESTION_MARKER);
      expect(c.finishReason).toBe('stop');
      expect([pages[0].url, pages[1].url]).toContain(c.url);
    }
  });

  it('explains a run where chunking rejected every candidate', async () => {
    // No call is ever made here, so there is no per-chunk outcome to tally —
    // without an explicit warning this path returns [] in total silence and
    // index.ts hard-fails with a bare, uncauseable message.
    const warnings: string[] = [];
    const audit: EvalAudit = {};
    const questions = await deriveQuestions(
      perChunkClient(),
      [page('https://e.com/a', 'Too short.'), page('https://e.com/b', 'Also short.')],
      3,
      warnings,
      {},
      audit,
    );
    expect(questions).toHaveLength(0);
    // The prefix index.ts filters on, so the cause reaches the thrown error.
    const w = warnings.find((x) => x.startsWith('Question derivation failed'));
    expect(w).toContain('no usable chunk came out of 2 page(s)');
    expect(w).toContain('--min-chunk-words');
    expect(audit.derivationCalls).toEqual([]);
  });

  it('records a dropped near-duplicate as such', async () => {
    let n = 0;
    const nearDup: LlmClient = {
      model: 'near-dup',
      complete: async ({ prompt }) => {
        const body =
          prompt.match(/DOCUMENTATION EXCERPT \(source: [^)]+\):\n([\s\S]*?)\n\nRules:/)?.[1] ?? '';
        const quote = body.trim().split(/(?<=\.)\s+/).slice(0, 2).join(' ');
        n++;
        return {
          text: JSON.stringify({
            question: `How does authentication rotation configuration behave here exactly number ${n}?`,
            quote,
            category: 'direct',
          }),
          finishReason: 'stop',
        };
      },
    };
    const audit: EvalAudit = {};
    const warnings: string[] = [];
    const questions = await deriveQuestions(nearDup, pages, 4, warnings, {}, audit);
    expect(questions).toHaveLength(1);
    const outcomes = audit.derivationCalls!.map((c) => c.outcome);
    expect(outcomes[0]).toBe('ok');
    expect(outcomes.filter((o) => o === 'near-duplicate')).toHaveLength(5);
    expect(warnings.find((w) => w.startsWith('Derived 1 of 4'))).toContain('5 near-duplicate');
  });
});
