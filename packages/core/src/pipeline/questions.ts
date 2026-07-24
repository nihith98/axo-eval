import type { LlmClient } from '../llm/client.js';
import { extractJson } from '../llm/client.js';
import { JSON_ONLY_RETRY, questionPrompt } from './prompts.js';
import { DEFAULTS, type DerivedQuestion, type EvalAudit, type IngestedPage } from '../types.js';

interface RawQuestion {
  question: string;
  chunkIndex: number;
  quote: string;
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
  const chunks = chunkPages(pages, opts);
  if (audit) audit.chunks = chunks.map((c) => ({ url: c.url, text: c.text }));
  if (chunks.length === 0) return [];

  const chunksBlock = chunks
    .map((c, i) => `### CHUNK ${i} (source: ${c.url})\n${c.text}`)
    .join('\n\n');

  const prompt = questionPrompt(chunksBlock, maxQuestions);
  if (audit) {
    audit.derivationPrompt = prompt;
    audit.derivationRawOutputs = [];
  }

  // On retry, append a corrective instruction — a model that wrapped its JSON
  // in prose once will do it again given the identical prompt.
  let raw: RawQuestion[] = [];
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      // json_mode is available on the client but deliberately not forced: the
      // hardened prompt alone reaches ~100% strict JSON on gemma (see
      // scripts/prompt-eval.mjs), and forcing json_mode slightly regressed
      // schema adherence on Ollama-served models.
      const output = await client.complete({
        prompt: attempt === 0 ? prompt : prompt + JSON_ONLY_RETRY,
        maxTokens: 4096,
      });
      audit?.derivationRawOutputs?.push(output); // capture verbatim, even if parsing throws
      raw = extractJson<RawQuestion[]>(output);
      break;
    } catch (err) {
      if (attempt === 1) {
        warnings.push(`Question derivation failed: ${(err as Error).message}`);
        return [];
      }
    }
  }

  // The model returned parseable JSON, but it may not match the schema — an
  // empty array, a wrapper object, or items with differently-named fields.
  // Recover common wrapper shapes, then (below) explain any silent drop so the
  // run doesn't fail with an opaque "no usable questions".
  const items = (coerceToArray(raw) ?? []) as RawQuestion[];
  if (audit) audit.parsedItemCount = items.length;
  if (!Array.isArray(raw) && items.length === 0) {
    warnings.push(
      `Question derivation returned a JSON ${raw === null ? 'null' : typeof raw}, not an array of ` +
        `{question, quote} items — the model did not follow the requested schema.`,
    );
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
      question: q.question.trim(),
      sourceUrl: chunk.url,
      sourcePassage: quote.slice(0, 1200),
      sourceContext: chunk.text,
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
  return questions;
}
