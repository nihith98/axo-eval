import { createClient, defaultModelFor } from './llm/client.js';
import { ingest } from './ingest/index.js';
import { deriveQuestions } from './pipeline/questions.js';
import { runDualConditions } from './pipeline/runner.js';
import { judgeAnswers } from './pipeline/judge.js';
import { scoreAll } from './pipeline/score.js';
import { DEFAULTS, type EvalConfig, type EvalReport, type ProgressCallback } from './types.js';

export * from './types.js';
export { createClient, defaultModelFor, extractJson } from './llm/client.js';
export { renderHtml } from './report/html.js';
export { renderBadge, formatPct } from './report/badge.js';
export { renderMarkdown } from './report/markdown.js';
export { ingest } from './ingest/index.js';
export { scoreCondition, scoreAll } from './pipeline/score.js';

/**
 * Run the full eval: ingest -> derive questions -> dual-condition answers ->
 * judge -> score. Degrades on partial failures (see report.warnings);
 * hard-fails only when no content or no questions could be produced.
 */
export async function runEval(config: EvalConfig, onProgress?: ProgressCallback): Promise<EvalReport> {
  const targetModel = config.targetModel ?? defaultModelFor('target');
  const questionModel = config.questionModel ?? defaultModelFor('questions');
  const judgeModel = config.judgeModel ?? defaultModelFor('judge');
  const maxQuestions = config.maxQuestions ?? DEFAULTS.maxQuestions;
  const maxPages = config.maxPages ?? DEFAULTS.maxPages;
  const maxGroundingChars = config.maxGroundingChars ?? DEFAULTS.maxGroundingChars;

  const [target, questionGen, judge] = await Promise.all([
    createClient(targetModel),
    createClient(questionModel),
    createClient(judgeModel),
  ]);

  const ingested = await ingest(config.url, maxPages, onProgress);
  const warnings = [...ingested.warnings];

  if (ingested.pages.length === 0 || ingested.groundingDoc.length === 0) {
    throw new Error(
      `No usable documentation content found at ${config.url}. ` +
        `Check the URL, or point at a docs page directly.`,
    );
  }

  let groundingDoc = ingested.groundingDoc;
  if (groundingDoc.length > maxGroundingChars) {
    groundingDoc = groundingDoc.slice(0, maxGroundingChars);
    warnings.push(
      `Grounding doc truncated to ${maxGroundingChars} chars (was ${ingested.groundingDoc.length}).`,
    );
  }

  onProgress?.({ stage: 'questions', message: 'Deriving questions from docs' });
  const questions = await deriveQuestions(questionGen, ingested.pages, maxQuestions, warnings, {
    chunkSize: config.chunkSize,
    maxChunks: config.maxChunks,
    maxChunksPerPage: config.maxChunksPerPage,
    minQuoteChars: config.minQuoteChars,
    minChunkWords: config.minChunkWords,
    maxLinkTextRatio: config.maxLinkTextRatio,
    chunkSimilarityThreshold: config.chunkSimilarityThreshold,
  });
  if (questions.length === 0) {
    // Surface the collected cause(s) — a bare message here made real
    // failures (bad key, wrong endpoint, unparseable output) undebuggable.
    const causes = warnings.filter(
      (w) => w.startsWith('Question derivation failed') || w.startsWith('Dropped question'),
    );
    throw new Error(
      `Question derivation produced no usable questions.${causes.length ? ` Cause: ${causes.join(' | ')}` : ''}`,
    );
  }

  const answers = await runDualConditions(target, questions, groundingDoc, onProgress);
  await judgeAnswers(judge, questions, answers, onProgress);

  onProgress?.({ stage: 'scoring', message: 'Aggregating scores' });
  const scores = scoreAll(answers);

  for (const [i, a] of answers.entries()) {
    for (const condition of ['cold', 'grounded'] as const) {
      if (a[condition].error) {
        warnings.push(`Q${i + 1} (${condition}): ${a[condition].error}`);
      }
    }
  }

  return {
    schemaVersion: 1,
    site: { url: config.url, title: ingested.siteTitle },
    generatedAt: new Date().toISOString(),
    target: { model: target.model },
    groundingSource: ingested.groundingSource,
    scores,
    questions: questions.map((q, i) => ({
      question: q.question,
      sourceUrl: q.sourceUrl,
      sourcePassage: q.sourcePassage,
      answers: answers[i],
    })),
    warnings,
    config: { maxQuestions, maxPages, questionModel, judgeModel },
  };
}
