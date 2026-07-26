import type { CompletionResult, LlmClient } from '../../llm/client.js';
import { extractJson, extractJsonObjects } from '../../llm/client.js';
import { JSON_ONLY_RETRY, singleQuestionPrompt } from '../prompts.js';
import { planCompletion } from '../budget.js';
import { chunkPages, jaccard, normalize, wordSet, type Chunk, type ChunkingOptions } from './chunking.js';
import { qualifyQuestion } from './naming.js';
import {
  DEFAULTS,
  QUESTION_CATEGORIES,
  type DerivationOutcome,
  type DerivedQuestion,
  type EvalAudit,
  type IngestedPage,
  type QuestionCategory,
} from '../../types.js';

export interface RawQuestion {
  question: string;
  chunkIndex?: number;
  quote: string;
  category?: string;
}

/**
 * Chunks derived per requested question. The surplus absorbs chunks that yield
 * nothing (unparseable reply, quote too short, near-duplicate); without it any
 * single chunk failure guarantees the question target is missed.
 */
export const CHUNK_MARGIN = 1.5;

/**
 * Content-word overlap above which two questions are the same question. Matches
 * the chunk-similarity threshold: independent per-chunk calls over shared
 * boilerplate produce near-identical questions that exact matching misses.
 */
export const QUESTION_SIMILARITY_THRESHOLD = 0.8;

/**
 * Size the chunk budget from the question target instead of configuring the two
 * independently. Previously `--questions 8` against a 5-chunk budget was
 * unreachable by construction — one question per chunk caps at 5 — and nothing
 * compared the numbers. Explicit `--max-chunks` / `--chunks-per-page` still win
 * (consistent with how presets behave), but now say so when they cap the run
 * below what was asked for.
 */
export function planChunkBudget(
  maxQuestions: number,
  pageCount: number,
  opts: ChunkingOptions,
): { maxChunks: number; maxChunksPerPage: number; warnings: string[] } {
  const pages = Math.max(1, pageCount);
  const targetChunks = Math.ceil(maxQuestions * CHUNK_MARGIN);
  const maxChunks = opts.maxChunks ?? targetChunks;
  const maxChunksPerPage = opts.maxChunksPerPage ?? Math.max(1, Math.ceil(targetChunks / pages));

  const warnings: string[] = [];
  if (opts.maxChunks !== undefined && opts.maxChunks < maxQuestions) {
    warnings.push(
      `--max-chunks ${opts.maxChunks} caps derivation at ${opts.maxChunks} question(s), ` +
        `below the ${maxQuestions} requested. Raise --max-chunks or lower --questions.`,
    );
  }
  if (opts.maxChunksPerPage !== undefined && opts.maxChunksPerPage * pages < maxQuestions) {
    warnings.push(
      `--chunks-per-page ${opts.maxChunksPerPage} across ${pages} page(s) caps derivation at ` +
        `${opts.maxChunksPerPage * pages} question(s), below the ${maxQuestions} requested. ` +
        `Raise --chunks-per-page / --pages, or lower --questions.`,
    );
  }
  return { maxChunks, maxChunksPerPage, warnings };
}


/**
 * Why a chunk produced no question — aggregated into one warning by the caller.
 * Defined in `types.ts` as `DerivationOutcome` because `DerivationCall` records
 * it; re-exported here under the name the pipeline uses.
 */
export type ChunkOutcome = DerivationOutcome;

/** Completion budget for one single-question reply — ~100 tokens of JSON. */
export const SINGLE_QUESTION_MAX_TOKENS = 512;

interface ChunkResult {
  outcome: ChunkOutcome;
  question?: DerivedQuestion;
  /** The category the model echoed back, when it returned one. */
  returnedCategory?: string;
  /** Transport/provider error text for a 'call-failed' outcome. */
  errorMessage?: string;
  /** The prompt actually sent (first attempt), for the audit trail. */
  prompt: string;
  /** Last completion text seen, verbatim. */
  rawOutput: string;
  /** Provider stop reason on the last completion; 'length' means cut off. */
  finishReason?: string;
}

/**
 * Derive one question from one chunk. Two attempts: the plain prompt, then the
 * JSON-only corrective if the first reply was unparseable. A chunk that fails
 * costs one question, never the run — which is the whole point of moving off a
 * single batch call whose truncation discarded every question after the cut.
 */
async function deriveOne(
  client: LlmClient,
  chunk: Chunk,
  category: QuestionCategory,
  opts: ChunkingOptions,
  minQuoteChars: number,
): Promise<ChunkResult> {
  const prompt = singleQuestionPrompt(chunk.text, chunk.url, category, opts.productName);
  const { maxTokens } = planCompletion(
    prompt.length,
    SINGLE_QUESTION_MAX_TOKENS,
    opts.contextTokens,
  );

  let truncated = false;
  // Captured pre-parse so the audit shows exactly what the model said, including
  // on the failure paths where there is nothing else to look at.
  let rawOutput = '';
  let finishReason: string | undefined;
  const trace = () => ({ prompt, rawOutput, finishReason });

  for (let attempt = 0; attempt < 2; attempt++) {
    let result: CompletionResult;
    try {
      result = await client.complete({
        prompt: attempt === 0 ? prompt : prompt + JSON_ONLY_RETRY,
        maxTokens,
        temperature: opts.temperature ?? 0, // deterministic extraction (D11)
        seed: opts.seed,
      });
    } catch (err) {
      // A misconfigured endpoint (wrong LLM_BASE_URL, 401, connection refused)
      // fails every chunk identically. Carry the provider's message up so the
      // zero-question warning can name the real cause instead of reporting
      // "no usable question came back" for what was never a model reply.
      return { outcome: 'call-failed', errorMessage: (err as Error).message, ...trace() };
    }
    rawOutput = result.text;
    finishReason = result.finishReason;
    if (result.finishReason === 'length') truncated = true;
    const raw = parseSingleQuestion(result.text);
    if (!raw) {
      if (attempt === 0) continue; // one corrective retry
      if (truncated) return { outcome: 'truncated', ...trace() };
      return {
        outcome: result.text.trim().length === 0 ? 'empty' : 'unparseable',
        ...trace(),
      };
    }

    const quote = raw.quote.trim();
    if (quote.length < minQuoteChars) {
      return { outcome: 'quote-too-short', returnedCategory: raw.category, ...trace() };
    }
    // The quote must actually come from the chunk we sent. Previously this was
    // attribution (find whichever chunk contains it, because models misnumber);
    // with one chunk per call it is validation — a quote that isn't here was
    // invented, and there is no ground truth to judge against.
    if (!normalize(chunk.text).includes(normalize(quote))) {
      return { outcome: 'quote-not-in-chunk', returnedCategory: raw.category, ...trace() };
    }

    return {
      outcome: 'ok',
      returnedCategory: raw.category,
      ...trace(),
      question: {
        // Ensure the question names the product so the cold condition isn't
        // handicapped by an under-specified "the API"/"the platform" (D12).
        question: qualifyQuestion(raw.question.trim(), opts.productName),
        sourceUrl: chunk.url,
        sourcePassage: quote.slice(0, 1200),
        sourceContext: chunk.text,
        category,
      },
    };
  }
  return { outcome: truncated ? 'truncated' : 'unparseable', ...trace() };
}

/**
 * Derive realistic developer questions from the ingested pages — one LLM call
 * per chunk, stopping once `maxQuestions` is reached. Each question carries the
 * verbatim source passage (display + key ground truth), the full chunk it came
 * from (judge context), and the source URL.
 */
export async function deriveQuestions(
  client: LlmClient,
  pages: IngestedPage[],
  maxQuestions: number,
  warnings: string[],
  opts: ChunkingOptions = {},
  audit?: EvalAudit,
): Promise<DerivedQuestion[]> {
  const minQuoteChars = opts.minQuoteChars ?? DEFAULTS.minQuoteChars;

  const budget = planChunkBudget(maxQuestions, pages.length, opts);
  warnings.push(...budget.warnings);
  const chunks = chunkPages(pages, {
    ...opts,
    maxChunks: budget.maxChunks,
    maxChunksPerPage: budget.maxChunksPerPage,
  });
  if (audit) audit.chunks = chunks.map((c) => ({ url: c.url, text: c.text }));
  if (chunks.length === 0) {
    // The one path where the user has least to go on: no call was ever made, so
    // no per-chunk outcome exists to tally. Returning silently here left the
    // hard-fail message bare — the exact silence this warning set exists to end.
    if (audit) audit.derivationCalls = [];
    warnings.push(
      `Question derivation failed: no usable chunk came out of ${pages.length} page(s). ` +
        `Every candidate was rejected as too short, mostly link text, or a near-duplicate. ` +
        `Lower --chunk-size / --min-chunk-words, or ingest more pages.`,
    );
    return [];
  }

  const questions: DerivedQuestion[] = [];
  const seen = new Set<string>();
  const seenSets: Set<string>[] = [];
  const outcomes: ChunkOutcome[] = [];
  if (audit) audit.derivationCalls = [];
  let attempted = 0;
  let callsFailed = 0;
  let firstError: string | undefined;
  let categoryReplies = 0;
  let categoryMismatches = 0;
  /**
   * Replies the server cut off, counted from finish_reason rather than from the
   * 'truncated' outcome. A cut reply frequently still parses — extractJsonObjects
   * exists to salvage exactly that — and then lands as quote-not-in-chunk or even
   * ok, so keying the --ctx advice off the outcome made it fire or not depending
   * on where the cut happened to land. The cut itself is the evidence that --ctx
   * disagrees with the endpoint, whatever the parser rescued.
   */
  let repliesCutOff = 0;

  for (const [i, chunk] of chunks.entries()) {
    if (questions.length >= maxQuestions) break;
    // Categories are assigned round-robin rather than requested as a set:
    // independent per-chunk calls cannot observe a global distribution the way
    // the old "use a MIX across the set" instruction assumed.
    const category = QUESTION_CATEGORIES[i % QUESTION_CATEGORIES.length];
    const result = await deriveOne(client, chunk, category, opts, minQuoteChars);
    attempted++;
    if (result.finishReason === 'length') repliesCutOff++;
    // One audit entry per call, recorded with the disposition the caller
    // actually settled on ('near-duplicate' is decided here, not in deriveOne).
    const record = (outcome: ChunkOutcome) => {
      outcomes.push(outcome);
      audit?.derivationCalls?.push({
        chunkIndex: i,
        url: chunk.url,
        requestedCategory: category,
        prompt: result.prompt,
        rawOutput: result.rawOutput,
        finishReason: result.finishReason,
        outcome,
      });
    };
    if (result.outcome === 'call-failed') {
      callsFailed++;
      firstError ??= result.errorMessage;
    }
    // Denominator is chunks that returned a parseable question — a chunk that
    // failed outright says nothing about category compliance.
    if (result.returnedCategory !== undefined) {
      categoryReplies++;
      if (result.returnedCategory.toLowerCase().trim() !== category) categoryMismatches++;
    }
    if (result.outcome !== 'ok' || !result.question) {
      // An 'ok' outcome with no question still produced nothing; record the
      // disposition, not the label, or the shortfall tally undercounts.
      record(result.outcome === 'ok' ? 'empty' : result.outcome);
      continue;
    }

    const key = normalize(result.question.question);
    const set = wordSet(result.question.question);
    if (seen.has(key) || seenSets.some((s) => jaccard(s, set) > QUESTION_SIMILARITY_THRESHOLD)) {
      record('near-duplicate');
      continue;
    }
    record('ok');
    seen.add(key);
    seenSets.push(set);
    questions.push(result.question);
  }

  // The stored label is the category the pipeline *requested*. That is honest
  // only while the model actually complies; when it doesn't, byCategory shows a
  // difficulty mix the questions don't have. Say so rather than let it pass.
  if (categoryReplies > 0 && categoryMismatches > categoryReplies / 2) {
    warnings.push(
      `The question model returned a different category than requested on ` +
        `${categoryMismatches} of ${categoryReplies} chunk(s); byCategory reflects requested ` +
        `categories and may overstate question difficulty. Try a stronger --question-model.`,
    );
  }

  // A run that quietly derives 2 of 8 and reports a confident delta from n=2 is
  // worse than one that fails: the numbers look authoritative. Always say what
  // the count rests on.
  if (questions.length < maxQuestions) {
    const failed = outcomes.filter((o) => o !== 'ok');
    const tally = [...new Set(failed)]
      .map((o) => `${failed.filter((f) => f === o).length} ${o}`)
      .join(', ');
    warnings.push(
      `Derived ${questions.length} of ${maxQuestions} requested questions from ` +
        `${chunks.length} chunk(s).` +
        (failed.length ? ` ${failed.length} chunk(s) yielded nothing: ${tally}.` : '') +
        // Named whenever *any* call failed, not only when all did: a partial
        // transport failure otherwise discards the one fact that explains it.
        (callsFailed > 0 ? ` First call failure: ${firstError ?? 'unknown error'}.` : ''),
    );
  }

  // finish_reason=length is the only available signal that --ctx disagrees with
  // the endpoint's real window, since --ctx is never sent to the server.
  if (repliesCutOff > 0) {
    warnings.push(
      `${repliesCutOff} question-model reply/replies were cut off by the server's output limit ` +
        `(finish_reason=length). Your --ctx setting may exceed the endpoint's actual context ` +
        `window (Ollama's num_ctx defaults to 4096 and counts the prompt). Lower --chunk-size ` +
        `or raise the server's context window.`,
    );
  }

  if (questions.length === 0) {
    // A misconfigured endpoint fails every chunk the same way. Reporting that
    // as "no usable question came back" would hide the only fact that matters.
    warnings.push(
      callsFailed > 0 && callsFailed === attempted
        ? `Question derivation failed: every call to the question model failed ` +
            `(${firstError ?? 'unknown error'}).`
        : `Question derivation failed: no usable question came back from any of the ` +
            `${chunks.length} chunk(s).`,
    );
  }
  return questions;
}

/** A parsed reply is usable only when both fields are present strings. */
const isSingleUsable = (o: unknown): o is RawQuestion =>
  !!o &&
  typeof o === 'object' &&
  typeof (o as RawQuestion).question === 'string' &&
  typeof (o as RawQuestion).quote === 'string';

/**
 * Parse a single-question reply, tolerating the envelopes small models produce:
 * a bare object, a one-element array, a `{question: {...}}` wrapper, fences, and
 * prose preambles. Returns the first usable item, or undefined when nothing
 * recoverable is present (including output truncated before a closing brace).
 */
export function parseSingleQuestion(output: string): RawQuestion | undefined {
  const candidates: unknown[] = [];
  try {
    const parsed = extractJson<unknown>(output);
    if (Array.isArray(parsed)) candidates.push(...parsed);
    else if (parsed && typeof parsed === 'object') {
      candidates.push(parsed, ...Object.values(parsed as Record<string, unknown>));
    }
  } catch {
    // Not a single parseable JSON value — fall through to the salvage path.
  }
  candidates.push(...extractJsonObjects<RawQuestion>(output));
  return candidates.find(isSingleUsable);
}
