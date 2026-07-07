import type { LlmClient } from '../llm/client.js';
import { extractJson } from '../llm/client.js';
import { questionPrompt } from './prompts.js';
import type { DerivedQuestion, IngestedPage } from '../types.js';

interface RawQuestion {
  question: string;
  chunkIndex: number;
  quote: string;
}

interface Chunk {
  url: string;
  text: string;
}

const CHUNK_SIZE = 2400;
const MAX_CHUNKS = 24;
/** One long page must not monopolize the chunk budget. */
const MAX_CHUNKS_PER_PAGE = 3;
/** Quotes shorter than this are headline stubs — no answerable ground truth. */
const MIN_QUOTE_CHARS = 40;

const normalize = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();

/**
 * Split ingested pages into question-derivation chunks. Chunks are taken
 * round-robin across pages (capped per page) so questions cover the whole
 * site instead of whatever page happened to be fetched first. Chunks whose
 * text duplicates an earlier chunk are skipped (mirrored pages, shared
 * boilerplate).
 */
export function chunkPages(pages: IngestedPage[]): Chunk[] {
  const perPage: Chunk[][] = pages.map((page) => {
    const chunks: Chunk[] = [];
    for (let i = 0; i < page.text.length && chunks.length < MAX_CHUNKS_PER_PAGE; i += CHUNK_SIZE) {
      chunks.push({ url: page.url, text: page.text.slice(i, i + CHUNK_SIZE) });
    }
    return chunks;
  });

  const interleaved: Chunk[] = [];
  const seen = new Set<string>();
  for (let round = 0; round < MAX_CHUNKS_PER_PAGE; round++) {
    for (const chunks of perPage) {
      const chunk = chunks[round];
      if (!chunk) continue;
      const key = normalize(chunk.text);
      if (seen.has(key)) continue;
      seen.add(key);
      interleaved.push(chunk);
      if (interleaved.length >= MAX_CHUNKS) return interleaved;
    }
  }
  return interleaved;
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
): Promise<DerivedQuestion[]> {
  const chunks = chunkPages(pages);
  if (chunks.length === 0) return [];

  const chunksBlock = chunks
    .map((c, i) => `### CHUNK ${i} (source: ${c.url})\n${c.text}`)
    .join('\n\n');

  const prompt = questionPrompt(chunksBlock, maxQuestions);

  let raw: RawQuestion[] = [];
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const output = await client.complete({ prompt, maxTokens: 4096 });
      raw = extractJson<RawQuestion[]>(output);
      break;
    } catch (err) {
      if (attempt === 1) {
        warnings.push(`Question derivation failed: ${(err as Error).message}`);
        return [];
      }
    }
  }

  const questions: DerivedQuestion[] = [];
  const seenQuestions = new Set<string>();
  let duplicates = 0;
  for (const q of raw) {
    if (!q?.question || !q?.quote) continue;
    const quote = q.quote.trim();
    // Repeated boilerplate across pages yields the same question per chunk;
    // keep the first occurrence only.
    const key = normalize(q.question);
    if (seenQuestions.has(key)) {
      duplicates++;
      continue;
    }
    seenQuestions.add(key);
    if (quote.length < MIN_QUOTE_CHARS) {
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
  return questions;
}
