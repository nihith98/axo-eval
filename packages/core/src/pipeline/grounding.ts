import { groundingBudgetChars } from './budget.js';
import type { DerivedQuestion, GroundingMode, IngestResult } from '../types.js';

export interface GroundingPlan {
  mode: GroundingMode;
  /** Grounding doc for each question, parallel to the `questions` array. */
  perQuestion: string[];
}

/** Concatenate ingested page content into a single grounding doc. */
function concatPages(pages: IngestResult['pages']): string {
  return pages.map((p) => `# ${p.title ?? p.url}\n${p.text}`).join('\n\n---\n\n');
}

/**
 * Return a `budget`-sized window of `content` centered on the source passage, so
 * a large page is truncated *around* the answer instead of at an arbitrary
 * offset that usually drops it (the old first-N-chars slice — see D6).
 */
function windowAround(content: string, passage: string, budget: number): string {
  if (content.length <= budget) return content;
  const needle = passage.slice(0, 200).toLowerCase();
  const idx = needle ? content.toLowerCase().indexOf(needle) : -1;
  if (idx < 0) return content.slice(0, budget);
  const start = Math.max(0, idx - Math.floor(budget / 2));
  return content.slice(start, start + budget);
}

/**
 * Decide what grounding content the grounded condition sees per question.
 *
 * Grounding is the real page content the questions were derived from — never the
 * `llms.txt` link *index* (D6). That file is a table of contents, not the docs;
 * stuffing it whole grounded the model in a map that lacked every tested fact and
 * suppressed what it already knew, so grounded scored *below* cold.
 *
 * - When the whole content doc fits `maxGroundingChars`, every question is
 *   grounded in all of it (`full-context`) — what pasting small docs does.
 * - Otherwise each question is grounded in the specific page its answer lives on
 *   (`navigated-retrieval`), windowed around the source passage — what a docs
 *   agent does: read the index, pick the relevant page, read that page.
 */
export function planGrounding(
  ingested: IngestResult,
  questions: DerivedQuestion[],
  maxGroundingChars: number,
  warnings: string[],
  contextTokens?: number,
): GroundingPlan {
  if (questions.length === 0 || ingested.groundingSource === 'none') {
    return { mode: 'none', perQuestion: questions.map(() => '') };
  }

  // Cap the grounding at what the model's window can actually hold (D13): a 60k
  // char doc dwarfs a 4096-token window, so the grounded prompt overflows and
  // the model returns empty. When a window is known, this is the real cap.
  const budget = groundingBudgetChars(maxGroundingChars, contextTokens);

  // The curated llms-full.txt is authoritative content — use it whole when it
  // fits. Every other source (llms.txt index, extracted pages) grounds in the
  // fetched page text instead, so the fact under test is actually present.
  const fullContent =
    ingested.groundingSource === 'llms-full.txt'
      ? ingested.groundingDoc
      : concatPages(ingested.pages);

  if (fullContent.length > 0 && fullContent.length <= budget) {
    return { mode: 'full-context', perQuestion: questions.map(() => fullContent) };
  }

  // Too big to stuff whole: retrieve the page each question's answer lives on.
  const pageByUrl = new Map(ingested.pages.map((p) => [p.url, p.text]));
  let truncated = 0;
  const perQuestion = questions.map((q) => {
    const page = pageByUrl.get(q.sourceUrl) ?? q.sourceContext ?? q.sourcePassage;
    const windowed = windowAround(page, q.sourcePassage, budget);
    if (windowed.length < page.length) truncated++;
    return windowed;
  });
  if (truncated > 0) {
    const capNote =
      budget < maxGroundingChars
        ? `${budget} chars (capped to fit the ${contextTokens}-token window)`
        : `${maxGroundingChars} chars`;
    warnings.push(
      `Grounding exceeded ${capNote}; used navigated retrieval — ` +
        `each question grounded in its source page, windowed around the answer.`,
    );
  }
  return { mode: 'navigated-retrieval', perQuestion };
}
