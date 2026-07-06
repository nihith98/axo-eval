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

/** Split ingested pages into question-derivation chunks (tracked by URL). */
export function chunkPages(pages: IngestedPage[]): Chunk[] {
  const chunks: Chunk[] = [];
  for (const page of pages) {
    for (let i = 0; i < page.text.length; i += CHUNK_SIZE) {
      chunks.push({ url: page.url, text: page.text.slice(i, i + CHUNK_SIZE) });
      if (chunks.length >= MAX_CHUNKS) return chunks;
    }
  }
  return chunks;
}

/**
 * Derive realistic developer questions from the ingested pages. Each question
 * carries the verbatim source passage and URL used later by the judge.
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
  for (const q of raw) {
    if (!q?.question || !q?.quote) continue;
    const chunk = chunks[q.chunkIndex];
    if (!chunk) {
      warnings.push(`Dropped question with invalid chunk index: ${q.question.slice(0, 60)}`);
      continue;
    }
    questions.push({
      question: q.question.trim(),
      sourceUrl: chunk.url,
      sourcePassage: q.quote.trim().slice(0, 1200),
    });
    if (questions.length >= maxQuestions) break;
  }
  return questions;
}
