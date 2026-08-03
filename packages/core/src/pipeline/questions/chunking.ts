import { DEFAULTS, type IngestedPage } from '../../types.js';

export interface Chunk {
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

export const normalize = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();

const wordCount = (s: string) => (s.match(/[A-Za-z0-9]+/g) ?? []).length;

/** Content-word set (≥4 chars) for near-duplicate detection via Jaccard. */
export const wordSet = (s: string) => new Set(normalize(s).match(/[a-z0-9]{4,}/g) ?? []);

export function jaccard(a: Set<string>, b: Set<string>): number {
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
