/** Verdict assigned by the LLM judge to a single answer. */
export type Verdict = 'correct' | 'partial' | 'incorrect';

export type GroundingSource =
  | 'llms-full.txt'
  | 'llms.txt'
  | 'extracted-pages'
  | 'none';

/**
 * How grounding content was assembled for the grounded condition:
 *  - 'full-context'       — the whole content doc fit the budget; every question
 *                           saw all of it (what pasting small docs does).
 *  - 'navigated-retrieval'— the content exceeded the budget, so each question was
 *                           grounded in the specific page its answer lives on
 *                           (what a docs agent does: index → pick page → read it).
 *  - 'none'               — no grounding available.
 * The llms.txt link *index* is never used as grounding content (D6): it is a map,
 * not the docs, and grounding the model in it suppressed what it knew.
 */
export type GroundingMode = 'full-context' | 'navigated-retrieval' | 'none';

export interface AnswerResult {
  text: string;
  verdict?: Verdict;
  hallucinated?: boolean;
  explanation?: string;
  /** Set when the answer or its grading failed; excluded from scoring. */
  error?: string;
}

export interface QuestionResult {
  question: string;
  sourceUrl: string;
  sourcePassage: string;
  answers: {
    cold: AnswerResult;
    grounded: AnswerResult;
  };
}

export interface ConditionScore {
  /** 0..1, (correct + 0.5*partial) / graded */
  accuracy: number;
  correct: number;
  partial: number;
  incorrect: number;
  hallucinations: number;
  /** answers that were successfully graded (denominator) */
  graded: number;
}

/**
 * EvalReport is a versioned public contract (schemaVersion 1).
 * Renderers and consumers adapt to it - never reshape it downstream.
 */
export interface EvalReport {
  schemaVersion: 1;
  site: { url: string; title?: string };
  generatedAt: string;
  target: { model: string };
  groundingSource: GroundingSource;
  /** How the grounded condition's context was assembled (D6). Additive to schema v1. */
  groundingMode: GroundingMode;
  scores: {
    cold: ConditionScore;
    grounded: ConditionScore;
    /** grounded.accuracy - cold.accuracy */
    delta: number;
  };
  questions: QuestionResult[];
  warnings: string[];
  config: {
    maxQuestions: number;
    maxPages: number;
    questionModel: string;
    judgeModel: string;
  };
}

export interface EvalConfig {
  /** Docs URL to evaluate (page, site root, or docs section). */
  url: string;
  /**
   * Model under test, served via the configured OpenAI-compatible endpoint
   * (e.g. "gpt-4.1", "claude-sonnet-5", "llama3.1:70b") or "mock:default".
   * Defaults resolve from LLM_TARGET_MODEL / LLM_MODEL env vars.
   */
  targetModel?: string;
  questionModel?: string;
  judgeModel?: string;
  maxQuestions?: number;
  maxPages?: number;
  /** Cap on grounding doc size passed to the model, in characters. */
  maxGroundingChars?: number;
  /** Question-derivation chunk size in characters. */
  chunkSize?: number;
  /** Total chunk budget across all pages. */
  maxChunks?: number;
  /** Per-page chunk cap so one long page can't monopolize the budget. */
  maxChunksPerPage?: number;
  /** Minimum source-quote length; shorter quotes are unjudgeable stubs. */
  minQuoteChars?: number;
  /** Reject candidate chunks with fewer than this many words (nav/boilerplate scraps). */
  minChunkWords?: number;
  /** Reject candidate chunks whose text is more than this fraction link/label lines (0..1). */
  maxLinkTextRatio?: number;
  /** Reject a chunk more similar than this (Jaccard, 0..1) to an already-kept chunk. */
  chunkSimilarityThreshold?: number;
}

export interface ProgressEvent {
  stage: 'fetch' | 'questions' | 'answers' | 'judging' | 'scoring';
  message: string;
  current?: number;
  total?: number;
}

export type ProgressCallback = (event: ProgressEvent) => void;

export interface DerivedQuestion {
  question: string;
  sourceUrl: string;
  /** Verbatim quote that answers the question (display + key ground truth). */
  sourcePassage: string;
  /** Full chunk the passage came from — wider context for the judge. */
  sourceContext?: string;
}

export interface IngestedPage {
  url: string;
  title?: string;
  text: string;
}

/**
 * Optional audit sink. `runEval` fills this in-place as it goes, so a caller
 * that passes one can persist exactly what the question-derivation model was
 * fed and what it returned — verbatim — for inspection. Populated even when the
 * run hard-fails (e.g. "no usable questions"), which is precisely when the raw
 * output matters most. Not part of the EvalReport contract.
 */
export interface EvalAudit {
  url?: string;
  questionModel?: string;
  generatedAt?: string;
  /** Chunks fed to the question model (the derivation input). */
  chunks?: { url: string; text: string }[];
  /** The exact derivation prompt sent to the model. */
  derivationPrompt?: string;
  /** Verbatim LLM completion(s), one entry per attempt (captured pre-parse). */
  derivationRawOutputs?: string[];
  /** How many items the model's JSON parsed into (before quality filtering). */
  parsedItemCount?: number;
  /** Questions that survived derivation + filtering. */
  derivedQuestions?: DerivedQuestion[];
  warnings?: string[];
  /** Set by the caller when the run threw. */
  error?: string;
}

export interface IngestResult {
  pages: IngestedPage[];
  groundingDoc: string;
  groundingSource: GroundingSource;
  siteTitle?: string;
  warnings: string[];
}

/**
 * Numeric pipeline defaults. Model defaults are intentionally NOT hardcoded —
 * they resolve from env (LLM_MODEL et al.) via llm/client.ts defaultModelFor()
 * so the tool stays provider-neutral.
 */
export const DEFAULTS = {
  maxQuestions: 12,
  maxPages: 25,
  maxGroundingChars: 60_000,
  chunkSize: 2400,
  maxChunks: 24,
  maxChunksPerPage: 3,
  minQuoteChars: 40,
  minChunkWords: 12,
  maxLinkTextRatio: 0.4,
  chunkSimilarityThreshold: 0.8,
} as const;
