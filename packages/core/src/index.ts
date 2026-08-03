import { createClient, defaultModelFor } from './llm/client.js';
import { ingest } from './ingest/index.js';
import { deriveQuestions, productNameFromTitle, productNameFromHost } from './pipeline/questions/index.js';
import { planGrounding } from './pipeline/grounding.js';
import { runDualConditions } from './pipeline/runner.js';
import { judgeAnswers } from './pipeline/judge.js';
import { scoreAll } from './pipeline/score.js';
import {
  AUDIT_SCHEMA_VERSION,
  DEFAULTS,
  type EvalAudit,
  type EvalConfig,
  type EvalReport,
  type ProgressCallback,
} from './types.js';

export * from './types.js';
export {
  createClient,
  defaultModelFor,
  extractJson,
  extractJsonObjects,
  repairJsonDelimiters,
} from './llm/client.js';
export {
  singleQuestionPrompt,
  judgePrompt,
  COLD_SYSTEM,
  groundedSystem,
  JSON_ONLY_RETRY,
  VERDICT_RETRY,
} from './pipeline/prompts.js';
export { renderHtml } from './report/html.js';
export { renderBadge, formatPct, isLowConfidence, LOW_CONFIDENCE_GRADED } from './report/badge.js';
export { renderMarkdown } from './report/markdown.js';
export { ingest } from './ingest/index.js';
export { scoreCondition, scoreAll } from './pipeline/score.js';
export { qualifyQuestion, productNameFromTitle, productNameFromHost } from './pipeline/questions/index.js';
export { planGrounding, type GroundingPlan } from './pipeline/grounding.js';

/**
 * Run the full eval: ingest -> derive questions -> dual-condition answers ->
 * judge -> score. Degrades on partial failures (see report.warnings);
 * hard-fails only when no content or no questions could be produced.
 */
export async function runEval(
  config: EvalConfig,
  onProgress?: ProgressCallback,
  audit?: EvalAudit,
): Promise<EvalReport> {
  // Stamped before anything can throw: the audit is persisted on the failure
  // path too, and a file with no version is exactly what I13 is about.
  if (audit) audit.auditSchemaVersion = AUDIT_SCHEMA_VERSION;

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
  if (audit) {
    audit.url = config.url;
    audit.questionModel = questionModel;
    audit.generatedAt = new Date().toISOString();
    audit.warnings = warnings; // by reference — reflects warnings pushed later
  }

  if (ingested.pages.length === 0 || ingested.groundingDoc.length === 0) {
    throw new Error(
      `No usable documentation content found at ${config.url}. ` +
        `Check the URL, or point at a docs page directly.`,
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
    contextTokens: config.contextTokens,
    temperature: config.questionTemperature ?? 0,
    seed: config.seed,
    productName: productNameFromTitle(ingested.siteTitle) ?? productNameFromHost(config.url),
  }, audit);
  if (audit) audit.derivedQuestions = questions;
  if (questions.length === 0) {
    // Surface the collected cause(s) — a bare message here made real
    // failures (bad key, wrong endpoint, unparseable output) undebuggable.
    const causes = warnings.filter(
      (w) =>
        w.startsWith('Question derivation') ||
        w.startsWith('Dropped question') ||
        // The shortfall warning carries the per-outcome tally — the only thing
        // that says *why* nothing came back. Dropping it here would leave the
        // hard-fail message as vague as it was before Task 8.
        w.startsWith('Derived '),
    );
    throw new Error(
      `Question derivation produced no usable questions.${causes.length ? ` Cause: ${causes.join(' | ')}` : ''}`,
    );
  }

  // Ground each question in the real page content its answer lives on — never
  // the llms.txt link index, which is a map, not the docs (D6).
  const grounding = planGrounding(ingested, questions, maxGroundingChars, warnings, config.contextTokens);
  const answers = await runDualConditions(
    target,
    questions,
    grounding.perQuestion,
    onProgress,
    config.contextTokens,
    config.targetTemperature,
    config.seed,
  );
  await judgeAnswers(
    judge,
    questions,
    answers,
    onProgress,
    config.contextTokens,
    config.judgeTemperature ?? 0,
    config.seed,
  );

  onProgress?.({ stage: 'scoring', message: 'Aggregating scores' });
  const scores = scoreAll(answers, questions);

  // A run where nothing could be graded scores a meaningless 0% — the judge
  // returned no usable verdict for any answer (D5). Surface that at the top
  // level so the number isn't read as "the model got everything wrong".
  for (const condition of ['cold', 'grounded'] as const) {
    if (questions.length > 0 && scores[condition].graded === 0) {
      const label = condition === 'cold' ? 'Cold' : 'Grounded';
      warnings.push(
        `${label} accuracy is 0% because 0 of ${questions.length} answer(s) could be graded — ` +
          `every judge call failed to return a usable verdict (see the Q… warnings below). ` +
          `The score is not meaningful; use a stronger model for the judge role (--judge).`,
      );
    }
  }

  for (const [i, a] of answers.entries()) {
    for (const condition of ['cold', 'grounded'] as const) {
      if (a[condition].error) {
        warnings.push(`Q${i + 1} (${condition}): ${a[condition].error}`);
      } else if (a[condition].unanswerable) {
        warnings.push(
          `Q${i + 1} (${condition}): judge found the source excerpt does not answer the ` +
            `question — excluded from scoring (derivation quality, not a model miss).`,
        );
      }
    }
  }

  return {
    schemaVersion: 1,
    site: { url: config.url, title: ingested.siteTitle },
    generatedAt: new Date().toISOString(),
    target: { model: target.model },
    groundingSource: ingested.groundingSource,
    groundingMode: grounding.mode,
    scores,
    questions: questions.map((q, i) => ({
      question: q.question,
      sourceUrl: q.sourceUrl,
      sourcePassage: q.sourcePassage,
      category: q.category,
      answers: answers[i],
    })),
    warnings,
    config: { maxQuestions, maxPages, questionModel, judgeModel },
  };
}
