/** Verdict assigned by the LLM judge to a single answer. */
export type Verdict = 'correct' | 'partial' | 'incorrect';

export type GroundingSource =
  | 'llms-full.txt'
  | 'llms.txt'
  | 'extracted-pages'
  | 'none';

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
  /** Model spec under test, e.g. "anthropic:claude-sonnet-5" or "mock:default". */
  targetModel?: string;
  questionModel?: string;
  judgeModel?: string;
  maxQuestions?: number;
  maxPages?: number;
  /** Cap on grounding doc size passed to the model, in characters. */
  maxGroundingChars?: number;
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
  sourcePassage: string;
}

export interface IngestedPage {
  url: string;
  title?: string;
  text: string;
}

export interface IngestResult {
  pages: IngestedPage[];
  groundingDoc: string;
  groundingSource: GroundingSource;
  siteTitle?: string;
  warnings: string[];
}

export const DEFAULTS = {
  targetModel: 'anthropic:claude-sonnet-5',
  questionModel: 'anthropic:claude-haiku-4-5',
  judgeModel: 'anthropic:claude-sonnet-5',
  maxQuestions: 12,
  maxPages: 25,
  maxGroundingChars: 60_000,
} as const;
