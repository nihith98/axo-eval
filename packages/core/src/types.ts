/** Verdict assigned by the LLM judge to a single answer. */
export type Verdict = 'correct' | 'partial' | 'incorrect';

/**
 * How a question stress-tests the model, beyond "is the answer in the docs"
 * (IMPROVEMENTS.md #2 — all-obvious questions don't stress-test capability):
 *  - 'direct'          — answer is stated plainly in the excerpt (the original,
 *                         only category this pipeline generated).
 *  - 'semantic-stress' — phrased to invite a plausible-sounding but wrong
 *                         answer (adjacent feature, similar-sounding term),
 *                         testing whether the model hallucinates under it.
 *  - 'ambiguous'        — under-specified in a way the docs actually resolve;
 *                         tests whether the model guesses or asks/qualifies.
 *  - 'edge-case'        — boundary condition or undocumented-looking corner
 *                         case; the docs may state the behavior OR be silent
 *                         on it — both are gradeable (see judgePrompt).
 * Optional and defaulted to 'direct' throughout — additive to schema v1, old
 * reports and small models that ignore the field still work.
 */
export type QuestionCategory = 'direct' | 'semantic-stress' | 'ambiguous' | 'edge-case';

export const QUESTION_CATEGORIES: readonly QuestionCategory[] = [
  'direct',
  'semantic-stress',
  'ambiguous',
  'edge-case',
];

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
  /**
   * The judge found the source excerpt does not actually answer the question
   * (D10) — a derivation-quality problem, not a model mistake. Excluded from
   * scoring so a bad question can't count against the model.
   */
  unanswerable?: boolean;
}

export interface QuestionResult {
  question: string;
  sourceUrl: string;
  sourcePassage: string;
  /** Defaults to 'direct' when absent (older reports, or a model that ignored the field). */
  category?: QuestionCategory;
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
  /** answers the judge flagged as unanswerable from the excerpt (D10); not scored */
  unanswerable?: number;
  /**
   * Same shape, broken out per question category — lets "direct: 100%,
   * edge-case: 40%" show up instead of one flat number (IMPROVEMENTS.md #1/#2).
   * `runEval` always populates this, but a derivation model that ignores the
   * "category" field yields every question defaulted to 'direct' (see
   * questions.ts's all-direct warning) — a single-key `{ direct: {...} }`
   * that equals the flat totals, not a meaningful breakdown. Only actually
   * absent when a caller invokes `scoreCondition`/`scoreAll` directly without
   * passing categories at all.
   */
  byCategory?: Partial<Record<QuestionCategory, Omit<ConditionScore, 'byCategory'>>>;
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
  /**
   * Target endpoint's context window in tokens (D9). When set, every LLM
   * prompt is budgeted to fit — derivation chunks are trimmed and completion
   * `max_tokens` is sized so prompt + output coexist. Essential for small local
   * models (e.g. Ollama gemma at 4096); leave unset for large hosted windows.
   */
  contextTokens?: number;
  /** Sampling temperature for the target model (D11); unset = provider default. */
  targetTemperature?: number;
  /** Sampling temperature for question derivation (D11); defaults to 0. */
  questionTemperature?: number;
  /** Sampling temperature for the judge (D11); defaults to 0. */
  judgeTemperature?: number;
  /**
   * Sampling seed (D11), sent on every role's request. Not a reproducibility
   * guarantee: it is only as deterministic as the endpoint honours it, and
   * question derivation has been observed to diverge under identical inputs
   * against an OpenAI-compatible local endpoint (D16).
   */
  seed?: number;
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
  /** Defaults to 'direct' when the model didn't tag one (see QuestionCategory). */
  category?: QuestionCategory;
}

export interface IngestedPage {
  url: string;
  title?: string;
  text: string;
}

/**
 * Why one chunk's derivation call ended the way it did. Declared here rather
 * than in the pipeline because `DerivationCall` (below) records it and `types.ts`
 * is the leaf module — `pipeline/questions/derive.ts` re-exports it as
 * `ChunkOutcome`. One definition, so the tally and the audit can never drift.
 */
export type DerivationOutcome =
  | 'ok'
  | 'empty'
  | 'unparseable'
  | 'truncated'
  | 'quote-too-short'
  | 'quote-not-in-chunk'
  | 'near-duplicate'
  /** The call itself never completed: bad base URL, 401, connection refused. */
  | 'call-failed';

/** One per-chunk derivation call, captured verbatim for inspection. */
export interface DerivationCall {
  chunkIndex: number;
  url: string;
  requestedCategory: QuestionCategory;
  prompt: string;
  /** Verbatim completion text, captured pre-parse. */
  rawOutput: string;
  /** Provider stop reason; "length" means the reply was cut off. */
  finishReason?: string;
  outcome: DerivationOutcome;
}

/**
 * Version of the `EvalAudit` shape written to `questions-audit.json`. Bump it
 * whenever the derivation record changes shape, the way `EvalReport` carries
 * `schemaVersion` (D4, I13).
 *
 * - **(absent)** — the whole-batch record released as 0.1.5 and 0.1.6:
 *   `derivationPrompt`, `derivationRawOutputs[]`, `parsedItemCount`. Version 1
 *   by implication; those artifacts exist and can never gain the field.
 * - **2** — per-chunk derivation: `derivationCalls[]`, one entry per call.
 *
 * Starting at 2 keeps every number unambiguous — no version identifies both
 * shapes. `derivationCalls.length` (calls) and `derivationRawOutputs.length`
 * (batch attempts) count different things, so a consumer that reads one as the
 * other gets a wrong number that looks right.
 */
export const AUDIT_SCHEMA_VERSION = 2;

/**
 * Optional audit sink. `runEval` fills this in-place as it goes, so a caller
 * that passes one can persist exactly what the question-derivation model was
 * fed and what it returned — verbatim — for inspection. Populated even when the
 * run hard-fails (e.g. "no usable questions"), which is precisely when the raw
 * output matters most. Not part of the EvalReport contract.
 */
export interface EvalAudit {
  /** Shape of this record — see AUDIT_SCHEMA_VERSION. Stamped by `runEval`. */
  auditSchemaVersion?: typeof AUDIT_SCHEMA_VERSION;
  url?: string;
  questionModel?: string;
  generatedAt?: string;
  /** Chunks fed to the question model (the derivation input). */
  chunks?: { url: string; text: string }[];
  /** One entry per per-chunk derivation call, in order. */
  derivationCalls?: DerivationCall[];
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
