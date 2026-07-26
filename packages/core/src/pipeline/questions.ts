import type { LlmClient } from '../llm/client.js';
import { extractJson, extractJsonObjects } from '../llm/client.js';
import { JSON_ONLY_RETRY, questionPrompt } from './prompts.js';
import { estimateTokens, planCompletion, PROMPT_SAFE_FRACTION } from './budget.js';
import {
  DEFAULTS,
  QUESTION_CATEGORIES,
  type DerivedQuestion,
  type EvalAudit,
  type IngestedPage,
  type QuestionCategory,
} from '../types.js';

interface RawQuestion {
  question: string;
  chunkIndex: number;
  quote: string;
  category?: string;
}

const CATEGORY_SET = new Set<string>(QUESTION_CATEGORIES);

/** Small/instruction-weak models drop or mis-tag "category" (D8); fall back to 'direct'. */
function normalizeCategory(raw: unknown): QuestionCategory {
  const c = String(raw ?? '').toLowerCase().trim();
  return CATEGORY_SET.has(c) ? (c as QuestionCategory) : 'direct';
}

interface Chunk {
  url: string;
  text: string;
}

/** Tunable chunking knobs; anything unset falls back to DEFAULTS. */
export interface ChunkingOptions {
  chunkSize?: number;
  maxChunks?: number;
  /** One long page must not monopolize the chunk budget. */
  maxChunksPerPage?: number;
  /** Quotes shorter than this are headline stubs — no answerable ground truth. */
  minQuoteChars?: number;
  /** Reject candidate chunks with fewer than this many words. */
  minChunkWords?: number;
  /** Reject candidate chunks whose text is more than this fraction link/label lines (0..1). */
  maxLinkTextRatio?: number;
  /** Reject a chunk more similar than this (Jaccard, 0..1) to an already-kept chunk. */
  chunkSimilarityThreshold?: number;
  /**
   * The target endpoint's context window in tokens (D9). When set, the
   * derivation prompt is trimmed to fit and the completion budget is sized so
   * prompt + output coexist — small local models (e.g. gemma at 4096) otherwise
   * silently truncate or return empty output.
   */
  contextTokens?: number;
  /** Sampling temperature for derivation (D11); defaults to 0 (deterministic). */
  temperature?: number;
  /** Sampling seed for reproducible derivation (D11). */
  seed?: number;
  /**
   * Product name for the docs under test (D12). Passed to the derivation prompt
   * so questions name the product, and used to rewrite any that slip through
   * with a deictic "the API"/"the platform" — otherwise the cold condition is
   * handicapped by not knowing the subject.
   */
  productName?: string;
}

const normalize = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();

const wordCount = (s: string) => (s.match(/[A-Za-z0-9]+/g) ?? []).length;

/** Content-word set (≥4 chars) for near-duplicate detection via Jaccard. */
const wordSet = (s: string) => new Set(normalize(s).match(/[a-z0-9]{4,}/g) ?? []);

function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let intersection = 0;
  for (const w of a) if (b.has(w)) intersection++;
  return intersection / (a.size + b.size - intersection);
}

/**
 * A line reads as link/label text (nav item, TOC entry) when it is a short,
 * unpunctuated label — bulleted or not. Descriptive bullets and prose (which
 * end in sentence punctuation) are not counted.
 */
const LINK_LABEL_MAX_WORDS = 6;
function isLinkLike(line: string): boolean {
  const t = line.trim();
  if (!t || t.startsWith('#')) return false;
  const body = t.startsWith('- ') ? t.slice(2).trim() : t;
  if (/[.!?:]$/.test(body) || /[.!?]\s/.test(body)) return false;
  return wordCount(body) > 0 && wordCount(body) <= LINK_LABEL_MAX_WORDS;
}

/** Fraction of a chunk's non-empty lines that read as link/label text. */
function linkTextRatio(text: string): number {
  const lines = text.split('\n').filter((l) => l.trim());
  if (lines.length === 0) return 0;
  const linkChars = lines.filter(isLinkLike).reduce((n, l) => n + l.trim().length, 0);
  const total = lines.reduce((n, l) => n + l.trim().length, 0);
  return total === 0 ? 0 : linkChars / total;
}

/** Word-boundary wrap for a single unit that alone exceeds the chunk size. */
function wordWrap(s: string, size: number): string[] {
  const out: string[] = [];
  let i = 0;
  while (i < s.length) {
    let end = Math.min(i + size, s.length);
    if (end < s.length) {
      const space = s.lastIndexOf(' ', end);
      if (space > i) end = space;
    }
    const piece = s.slice(i, end).trim();
    if (piece) out.push(piece);
    i = end;
  }
  return out;
}

/** Split one line into sentence units, falling back to word wrap when huge. */
function splitLongLine(line: string, size: number): string[] {
  const sentences = line.match(/[^.!?]+[.!?]+|[^.!?]+$/g) ?? [line];
  const out: string[] = [];
  for (const raw of sentences) {
    const s = raw.trim();
    if (!s) continue;
    if (s.length <= size) out.push(s);
    else out.push(...wordWrap(s, size));
  }
  return out;
}

/**
 * Pack page text into chunks that never cut a word or a sentence. Lines (block
 * boundaries) and sentences are the seams; an oversized single sentence falls
 * back to word-boundary wrapping. Line structure is preserved so link/label
 * density stays measurable.
 */
function splitIntoChunks(text: string, size: number): string[] {
  const chunks: string[] = [];
  let cur = '';
  const flush = () => {
    const t = cur.trim();
    if (t) chunks.push(t);
    cur = '';
  };
  for (const line of text.split('\n')) {
    const units = line.length > size ? splitLongLine(line, size) : [line];
    for (const unit of units) {
      if (cur && cur.length + 1 + unit.length > size) flush();
      cur = cur ? `${cur}\n${unit}` : unit;
    }
  }
  flush();
  return chunks;
}

/**
 * Split ingested pages into question-derivation chunks. Chunks are taken
 * round-robin across pages (capped per page) so questions cover the whole
 * site instead of whatever page happened to be fetched first. Candidate chunks
 * are rejected when too short, mostly link/label text, or near-duplicates of
 * an already-kept chunk (mirrored pages, shared boilerplate) — bad chunks make
 * every downstream number meaningless.
 */
export function chunkPages(pages: IngestedPage[], opts: ChunkingOptions = {}): Chunk[] {
  const chunkSize = opts.chunkSize ?? DEFAULTS.chunkSize;
  const maxChunks = opts.maxChunks ?? DEFAULTS.maxChunks;
  const maxChunksPerPage = opts.maxChunksPerPage ?? DEFAULTS.maxChunksPerPage;
  const minChunkWords = opts.minChunkWords ?? DEFAULTS.minChunkWords;
  const maxLinkTextRatio = opts.maxLinkTextRatio ?? DEFAULTS.maxLinkTextRatio;
  const similarityThreshold = opts.chunkSimilarityThreshold ?? DEFAULTS.chunkSimilarityThreshold;

  const perPage = pages.map((page) => splitIntoChunks(page.text, chunkSize));
  const maxRounds = perPage.reduce((n, c) => Math.max(n, c.length), 0);

  const kept: Chunk[] = [];
  const keptSets: Set<string>[] = [];
  const keptPerPage = new Array(pages.length).fill(0);

  for (let round = 0; round < maxRounds; round++) {
    for (let pi = 0; pi < perPage.length; pi++) {
      if (kept.length >= maxChunks) return kept;
      if (keptPerPage[pi] >= maxChunksPerPage) continue;
      const text = perPage[pi][round];
      if (text === undefined) continue;
      if (wordCount(text) < minChunkWords) continue;
      if (linkTextRatio(text) > maxLinkTextRatio) continue;
      const set = wordSet(text);
      if (keptSets.some((s) => jaccard(s, set) > similarityThreshold)) continue;
      kept.push({ url: pages[pi].url, text });
      keptSets.push(set);
      keptPerPage[pi]++;
    }
  }
  return kept;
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

/** Deictic phrases a docs question uses instead of naming the product (D12). */
const DEICTIC =
  /\bthe (API|Dashboard|platform|service|product|SDK|CLI|library|docs|documentation|app|console)\b/i;

/**
 * Ensure a question names the product (D12). A question like "How do I use the
 * API?" leaves the cold condition guessing the subject and unfairly inflates the
 * grounding delta. When the product isn't already named, rewrite the first
 * deictic phrase ("the API" → "Stripe's API"); if there's nothing safe to
 * rewrite, leave it unchanged.
 */
export function qualifyQuestion(question: string, productName?: string): string {
  const name = productName?.trim();
  if (!name) return question;
  if (question.toLowerCase().includes(name.toLowerCase())) return question;
  return question.replace(DEICTIC, `${name}'s $1`);
}

/**
 * Derive a clean product name from a docs page title (D12): take the part
 * before a separator and drop generic "Documentation"/"Docs"-style suffixes,
 * so "Stripe Documentation" and "Stripe | Payments" both yield "Stripe".
 */
export function productNameFromTitle(title?: string): string | undefined {
  if (!title) return undefined;
  const cleaned = title
    .split(/\s[|–—:]\s/)[0]
    .replace(/\b(documentation|docs|developer docs|api reference|reference|help center|guides?)\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned || undefined;
}

/** Common docs subdomains that aren't the product name. */
const HOST_STOPWORDS = new Set(['www', 'docs', 'developer', 'developers', 'api', 'help', 'support', 'learn', 'app']);

/**
 * Fallback product name from the URL host when no title was extracted (D15).
 * The docs root is often JS-heavy and skipped, leaving `siteTitle` undefined and
 * D12 inactive; the hostname still carries the product ("docs.stripe.com" →
 * "Stripe"). Takes the last non-stopword label before the TLD and capitalizes it.
 */
export function productNameFromHost(url: string): string | undefined {
  let host: string;
  try {
    host = new URL(url).hostname;
  } catch {
    return undefined;
  }
  const labels = host.split('.').filter(Boolean).slice(0, -1); // drop the TLD
  const meaningful = labels.filter((l) => !HOST_STOPWORDS.has(l.toLowerCase()));
  const name = meaningful[meaningful.length - 1];
  return name ? name.charAt(0).toUpperCase() + name.slice(1) : undefined;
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
  let chunks = chunkPages(pages, opts);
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
    const claimed = chunks[q.chunkIndex];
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
