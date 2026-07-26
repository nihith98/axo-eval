import type { LlmClient } from '../../llm/client.js';
import { extractJson, extractJsonObjects } from '../../llm/client.js';
import { JSON_ONLY_RETRY, questionPrompt } from '../prompts.js';
import { estimateTokens, planCompletion, PROMPT_SAFE_FRACTION } from '../budget.js';
import { chunkPages, normalize, type Chunk, type ChunkingOptions } from './chunking.js';
import { qualifyQuestion } from './naming.js';
import {
  DEFAULTS,
  QUESTION_CATEGORIES,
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

const CATEGORY_SET = new Set<string>(QUESTION_CATEGORIES);

/**
 * Chunks derived per requested question. The surplus absorbs chunks that yield
 * nothing (unparseable reply, quote too short, near-duplicate); without it any
 * single chunk failure guarantees the question target is missed.
 */
export const CHUNK_MARGIN = 1.5;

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

/** Small/instruction-weak models drop or mis-tag "category" (D8); fall back to 'direct'. */
function normalizeCategory(raw: unknown): QuestionCategory {
  const c = String(raw ?? '').toLowerCase().trim();
  return CATEGORY_SET.has(c) ? (c as QuestionCategory) : 'direct';
}

/**
 * Small/instruction-weak models sometimes wrap the array in an object
 * ({ questions: [...] }, { items: [...] }, …). Recover the first array-valued
 * property so a wrapper doesn't cost the whole run.
 */
function coerceToArray(raw: unknown): unknown[] | undefined {
  if (Array.isArray(raw)) return raw;
  if (raw && typeof raw === 'object') {
    for (const val of Object.values(raw as Record<string, unknown>)) {
      if (Array.isArray(val)) return val;
    }
  }
  return undefined;
}

/** A parsed item is usable only if it carries both a question and a quote. */
const isUsable = (o: unknown): o is RawQuestion =>
  !!o && typeof o === 'object' && 'question' in o && 'quote' in o;
const usableCount = (items: RawQuestion[]) => items.filter(isUsable).length;

/**
 * Parse the derivation reply into raw items, tolerating the ways small models
 * malform the envelope (D8). The clean path takes a single JSON value (array,
 * or a `{questions:[…]}` wrapper); the salvage path harvests every recoverable
 * object when the model concatenated arrays, truncated one mid-generation, or
 * corrupted a single object. Whichever surfaces more *usable* items wins; on a
 * tie the clean parse is kept so it still preserves wrong-field objects for the
 * "wrong key names" diagnostic downstream.
 */
function parseQuestionItems(output: string): RawQuestion[] {
  let clean: RawQuestion[] = [];
  try {
    clean = (coerceToArray(extractJson<unknown>(output)) ?? []) as RawQuestion[];
  } catch {
    // Not a single parseable JSON value — rely on the salvage path.
  }
  const salvaged = extractJsonObjects<RawQuestion>(output);
  return usableCount(salvaged) > usableCount(clean) ? salvaged : clean;
}

/** Distinct object keys across the first few items — for diagnostics. */
function sampleKeys(items: unknown[]): string {
  const keys = new Set<string>();
  for (const it of items.slice(0, 5)) {
    if (it && typeof it === 'object') for (const k of Object.keys(it)) keys.add(k);
  }
  return [...keys].slice(0, 10).join(', ');
}

/**
 * Derive realistic developer questions from the ingested pages. Each question
 * carries the verbatim source passage (display + key ground truth), the full
 * chunk it came from (judge context), and the source URL.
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
  const contextTokens = opts.contextTokens;
  const productName = opts.productName;
  const budget = planChunkBudget(maxQuestions, pages.length, opts);
  warnings.push(...budget.warnings);
  let chunks = chunkPages(pages, {
    ...opts,
    maxChunks: budget.maxChunks,
    maxChunksPerPage: budget.maxChunksPerPage,
  });
  if (chunks.length === 0) {
    if (audit) audit.chunks = [];
    return [];
  }

  const buildBlock = (cs: Chunk[]) =>
    cs.map((c, i) => `### CHUNK ${i} (source: ${c.url})\n${c.text}`).join('\n\n');

  // Keep the derivation prompt inside the model's context window (D9). A prompt
  // that fills the window makes small servers truncate the input or return an
  // empty completion, killing the run. Drop trailing chunks until the assembled
  // prompt fits the safe fraction of the window, leaving room to generate.
  if (contextTokens && contextTokens > 0) {
    const safeInputTokens = Math.floor(contextTokens * PROMPT_SAFE_FRACTION);
    let dropped = 0;
    while (
      chunks.length > 1 &&
      estimateTokens(questionPrompt(buildBlock(chunks), maxQuestions, productName).length) >
        safeInputTokens
    ) {
      chunks = chunks.slice(0, -1);
      dropped++;
    }
    if (dropped > 0) {
      warnings.push(
        `Question derivation: dropped ${dropped} chunk(s) to fit the ${contextTokens}-token context ` +
          `window — raise --ctx or use a larger-context model to cover more of the docs.`,
      );
    }
  }

  if (audit) audit.chunks = chunks.map((c) => ({ url: c.url, text: c.text }));

  const initialPrompt = questionPrompt(buildBlock(chunks), maxQuestions, productName);
  if (audit) {
    audit.derivationPrompt = initialPrompt;
    audit.derivationRawOutputs = [];
  }
  const { promptOverflow } = planCompletion(
    initialPrompt.length,
    Math.max(1024, maxQuestions * 128),
    contextTokens,
  );
  if (promptOverflow) {
    warnings.push(
      `Question derivation prompt (~${estimateTokens(initialPrompt.length)} tokens) is large for the ` +
        `${contextTokens}-token context window; output may be truncated. Lower --chunk-size / ` +
        `--max-chunks or raise --ctx.`,
    );
  }

  // Derivation attempt loop. Two failure modes are handled differently (D14):
  //  - empty output → the prompt is too big for the model; shrink the chunk set
  //    and retry (small models return nothing for a large prompt but succeed on
  //    a smaller one). Resending the same prompt with a longer suffix — the old
  //    behavior — just fails identically.
  //  - non-empty but unparseable → a formatting problem; retry once with the
  //    JSON-only corrective, then give up.
  let items: RawQuestion[] = [];
  let activeChunks = chunks;
  let correctiveUsed = false;
  for (let guard = 0; guard < 6; guard++) {
    const prompt = questionPrompt(buildBlock(activeChunks), maxQuestions, productName);
    const { maxTokens: derivationMaxTokens } = planCompletion(
      prompt.length,
      Math.max(1024, maxQuestions * 128),
      contextTokens,
    );
    let output: string;
    try {
      // json_mode is available on the client but deliberately not forced: the
      // hardened prompt alone reaches ~100% strict JSON on gemma (see
      // scripts/prompt-eval.mjs), and forcing json_mode slightly regressed
      // schema adherence on Ollama-served models.
      ({ text: output } = await client.complete({
        prompt: correctiveUsed ? prompt + JSON_ONLY_RETRY : prompt,
        maxTokens: derivationMaxTokens,
        temperature: opts.temperature ?? 0, // deterministic extraction (D11)
        seed: opts.seed,
      }));
    } catch (err) {
      warnings.push(`Question derivation failed: ${(err as Error).message}`);
      if (audit) audit.parsedItemCount = 0;
      return [];
    }
    audit?.derivationRawOutputs?.push(output); // capture verbatim, even if parsing fails
    // Recover every usable question, tolerating malformed JSON envelopes (D8).
    items = parseQuestionItems(output);
    if (items.length > 0) break;

    if (output.trim().length === 0 && activeChunks.length > 1) {
      activeChunks = activeChunks.slice(0, Math.max(1, Math.floor(activeChunks.length / 2)));
      warnings.push(
        `Question derivation returned empty output; retrying with ${activeChunks.length} chunk(s) ` +
          `(prompt too large for the model).`,
      );
      continue;
    }
    if (!correctiveUsed) {
      correctiveUsed = true; // one JSON-only corrective retry for unparseable prose
      continue;
    }
    break; // exhausted
  }
  if (audit) audit.parsedItemCount = items.length;
  if (items.length === 0) {
    warnings.push('Question derivation failed: no parseable {question, quote} items in the model output.');
    return [];
  }

  const questions: DerivedQuestion[] = [];
  const seenQuestions = new Set<string>();
  let duplicates = 0;
  let missingFields = 0;
  for (const q of items) {
    if (!q?.question || !q?.quote) {
      missingFields++;
      continue;
    }
    const quote = q.quote.trim();
    // Repeated boilerplate across pages yields the same question per chunk;
    // keep the first occurrence only.
    const key = normalize(q.question);
    if (seenQuestions.has(key)) {
      duplicates++;
      continue;
    }
    seenQuestions.add(key);
    if (quote.length < minQuoteChars) {
      warnings.push(`Dropped question (source quote too short to judge): ${q.question.slice(0, 80)}`);
      continue;
    }

    // Attribute by content, not by the model's claimed index: prefer the
    // chunk that actually contains the quote (models frequently misnumber).
    const claimed = q.chunkIndex === undefined ? undefined : chunks[q.chunkIndex];
    const containing = chunks.find((c) => normalize(c.text).includes(normalize(quote)));
    const chunk = containing ?? claimed;
    if (!chunk) {
      warnings.push(`Dropped question with invalid chunk index: ${q.question.slice(0, 60)}`);
      continue;
    }

    questions.push({
      // Ensure the question names the product so the cold condition isn't
      // handicapped by an under-specified "the API"/"the platform" (D12).
      question: qualifyQuestion(q.question.trim(), productName),
      sourceUrl: chunk.url,
      sourcePassage: quote.slice(0, 1200),
      sourceContext: chunk.text,
      category: normalizeCategory(q.category),
    });
    if (questions.length >= maxQuestions) break;
  }
  if (duplicates > 0) {
    warnings.push(`Dropped ${duplicates} duplicate question(s) — repeated content across pages.`);
  }
  // Nothing survived even though the model produced items: say why, instead of
  // letting the caller throw a bare "no usable questions".
  if (questions.length === 0 && items.length > 0) {
    warnings.push(
      missingFields === items.length
        ? `Question derivation parsed ${items.length} item(s) but kept 0 — none had both a ` +
            `"question" and a "quote" field (saw keys: ${sampleKeys(items) || 'none'}). ` +
            `The model likely used different field names.`
        : `Question derivation parsed ${items.length} item(s) but kept 0 usable question(s) — ` +
            `see the dropped-question warnings above.`,
    );
  }
  // A model that ignores the new "category" field (small/instruction-weak
  // models, per D8) leaves every question defaulted to 'direct' — the
  // per-category breakdown then just restates the flat totals under one key,
  // silently looking like a no-op decomposition. Say so instead of letting
  // that pass quietly (degrade-and-warn, not degrade-and-hide, per pipeline
  // failure policy).
  if (questions.length > 1 && questions.every((q) => q.category === 'direct')) {
    warnings.push(
      `Question derivation returned no non-'direct' categories — the question model likely ` +
        `ignored the "category" field. scores.*.byCategory will only show 'direct', not a ` +
        `meaningful breakdown; try a stronger --question-model.`,
    );
  }
  return questions;
}

/** Stricter than the batch `isUsable`: both fields must be present strings. */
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
