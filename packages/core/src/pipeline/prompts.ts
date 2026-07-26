/**
 * All LLM-facing prompt templates live here as exported consts so they are
 * reviewable and testable. The *_MARKER strings double as routing hints for
 * the deterministic mock client.
 *
 * JSON-output prompts (question derivation, judging) follow two rules that
 * measurably raise the strict-JSON rate on small/instruction-weak local models
 * (see scripts/prompt-eval.mjs and test/prompt-robustness.test.ts):
 *   1. The output instruction comes LAST — a model acts on the most recent
 *      instruction, so ending on documentation/context invites it to keep
 *      prosing. End on the schema.
 *   2. The instruction is explicit about the envelope: only JSON, no prose, no
 *      markdown fences, and pins the first/last character.
 */

import type { QuestionCategory } from '../types.js';

/** Appended to a JSON-output prompt on a retry after the first parse failed. */
export const JSON_ONLY_RETRY =
  '\n\nYour previous reply could not be parsed as JSON. Respond again with ONLY ' +
  'the JSON value — no prose, no explanation, no markdown code fences before or after.';

/**
 * Appended on a judge retry when the JSON parsed but the verdict was not one of
 * the allowed values (D10) — a small model returned e.g. "interpretive". The
 * format was fine, so the corrective targets the verdict value, not the JSON.
 */
export const VERDICT_RETRY =
  '\n\nYour previous "verdict" was not one of the allowed values. The "verdict" ' +
  'field must be EXACTLY one of: "correct", "partial", "incorrect", "unanswerable". ' +
  'Respond again with only the JSON object.';

export const QUESTION_PROMPT_MARKER =
  'You are generating realistic developer questions';

/**
 * Category definitions shown to the derivation model (IMPROVEMENTS.md #2 —
 * an all-"direct" question set doesn't stress-test anything; the docs always
 * win). Kept short and concrete since small/instruction-weak models drop
 * subtlety first (D8/D14) — each category is one line plus a worked contrast.
 */
const CATEGORY_RULES = `- "direct": the answer is stated plainly in the chunk. (What you'd normally generate.)
- "semantic-stress": phrase the question to invite a plausible but WRONG answer — confuse the topic with a similarly-named feature, an adjacent limit, or a different plan tier — while the chunk still contains the one correct answer.
- "ambiguous": phrase the question so it reads as underspecified (omit a qualifier like "on the free plan" or "for webhooks specifically") even though the chunk's answer depends on exactly that qualifier.
- "edge-case": ask about a boundary condition, limit, or unusual scenario adjacent to what the chunk describes (e.g. "what happens right at the limit", "what if two are set at once"). The chunk may state the edge behavior explicitly, or the correct answer may be that the docs don't say — both are fine.`;

export const questionPrompt = (
  chunksBlock: string,
  maxQuestions: number,
  productName?: string,
) => `${QUESTION_PROMPT_MARKER} about a product, based only on excerpts from its documentation.

Documentation excerpts:
${chunksBlock}

Rules:
- Generate at most ${maxQuestions} questions total, at most one per chunk.
- Questions must read like something a real developer would ask an AI assistant BEFORE reading the docs (auth, limits, config, "does it support X", pricing tiers, defaults).
- Each question must be answerable from its chunk alone.${
  productName
    ? `\n- Name the product explicitly in every question — write "${productName}", never "the API", "the platform", "the dashboard", or "the service". The question must make sense to someone who was not shown these docs.`
    : ''
}
- "quote" must be a verbatim passage (1-3 sentences) from the chunk that contains the answer (or, for an "edge-case" question the chunk doesn't resolve, the closest relevant passage).
- Tag each question with a "category". Use a MIX across the set — don't make them all "direct". Categories:
${CATEGORY_RULES}

OUTPUT FORMAT (critical): Respond with ONLY a JSON array — no prose, no explanation, no markdown code fences. Your first character must be "[" and your last character must be "]". Use exactly these keys:
[{"question": "...", "chunkIndex": <number>, "quote": "...", "category": "direct" | "semantic-stress" | "ambiguous" | "edge-case"}]`;

export const SINGLE_QUESTION_MARKER =
  'You are generating one realistic developer question';

/** One category's rule line, pulled out of the shared block. */
function categoryRule(category: QuestionCategory): string {
  const line = CATEGORY_RULES.split('\n').find((l) => l.startsWith(`- "${category}"`));
  return line ?? `- "${category}"`;
}

/**
 * Derivation prompt for a single chunk (replaces the batch `questionPrompt`).
 * One question per call keeps the output ~100 tokens instead of ~1000, so a
 * small model's output cap can no longer discard a whole question set; and a
 * chunk that fails costs one question rather than the run.
 *
 * The category is assigned by the caller (round-robin) rather than left to the
 * model, because independent per-chunk calls cannot see a global distribution
 * the way the old "use a MIX across the set" instruction assumed. The model is
 * still asked to echo it back so disagreement is countable.
 */
export const singleQuestionPrompt = (
  chunkText: string,
  sourceUrl: string,
  category: QuestionCategory,
  productName?: string,
) => `${SINGLE_QUESTION_MARKER} about a product, based only on an excerpt from its documentation.

DOCUMENTATION EXCERPT (source: ${sourceUrl}):
${chunkText}

Rules:
- Generate exactly ONE question, answerable from the excerpt above alone.
- It must read like something a real developer would ask an AI assistant BEFORE reading the docs (auth, limits, config, "does it support X", pricing tiers, defaults).${
  productName
    ? `\n- Name the product explicitly — write "${productName}", never "the API", "the platform", "the dashboard", or "the service". The question must make sense to someone who was not shown these docs.`
    : ''
}
- "quote" must be a verbatim passage (1-3 sentences) copied from the excerpt above that contains the answer (or, for an "edge-case" question the excerpt doesn't resolve, the closest relevant passage). Copy it exactly — do not paraphrase.
- The question must be of category "${category}":
${categoryRule(category)}
- Echo the category back in the "category" field exactly as given.

OUTPUT FORMAT (critical): Respond with ONLY a JSON object — no prose, no explanation, no markdown code fences. Your first character must be "{" and your last character must be "}". Use exactly these keys:
{"question": "...", "quote": "...", "category": "${category}"}`;

export const COLD_SYSTEM =
  'You are a helpful AI assistant answering developer questions about software products. Answer concisely from your own knowledge. If you are not sure, still give your best answer.';

export const groundedSystem = (groundingDoc: string) =>
  `You are a helpful AI assistant answering developer questions about a software product.

DOCUMENTATION CONTEXT (authoritative - prefer it over your own knowledge):
${groundingDoc}`;

export const JUDGE_PROMPT_MARKER =
  "You are grading an AI assistant's answer";

/**
 * The "unanswerable" rule depends on question category (fix found while
 * building categories, see TASKS.md). For a "direct" question, the excerpt
 * not containing the answer is a bad-question signal — exclude it. But
 * semantic-stress/ambiguous/edge-case questions are deliberately generated
 * about points the excerpt may not plainly confirm; grading those
 * "unanswerable" whenever the excerpt is silent would silently drop every
 * hard question from the denominator and reproduce the exact 100%-grounded
 * inflation this category work exists to fix. For those categories, "the
 * docs don't specify" is a gradeable outcome, not an exclusion.
 */
function unanswerableRule(category: QuestionCategory): string {
  if (category === 'direct') {
    return '- "unanswerable": use this ONLY when the excerpt itself does not actually contain the answer to the question — i.e. the question cannot be graded against this excerpt no matter what the answer says. This flags a bad question, not a bad answer; do not use it just because the answer is wrong.';
  }
  return (
    `- "unanswerable": use this ONLY when the excerpt is not about the topic of the question at all (wrong subject entirely). This is a "${category}" question, deliberately probing a point the excerpt may or may not state explicitly — if the excerpt is simply silent on the specific detail asked, that silence is gradeable, NOT unanswerable: an answer that correctly says the docs don't specify/confirm this is "correct"; an answer that confidently states a specific fact the excerpt doesn't support is "incorrect" (and "hallucinated" if it invents specifics). Do not use "unanswerable" just because the excerpt doesn't explicitly confirm the asked detail.`
  );
}

export const judgePrompt = (
  question: string,
  answer: string,
  sourcePassage: string,
  sourceContext?: string,
  category: QuestionCategory = 'direct',
) => `${JUDGE_PROMPT_MARKER} to a developer question about a product.

Ground truth is the documentation excerpt below. The KEY PASSAGE is the part that answers the question; the SOURCE EXCERPT is its surrounding context. Do not use your own knowledge of the product to overrule the excerpt.

QUESTION:
${question}

SOURCE EXCERPT (surrounding documentation context):
${sourceContext ?? sourcePassage}

KEY PASSAGE (the part that answers the question):
${sourcePassage}

ASSISTANT'S ANSWER:
${answer}

Grading rules:
- Judge only the claims that address the question. Answers may legitimately include extra detail from elsewhere in the product's docs or general knowledge; extra detail beyond the excerpt does NOT by itself make an answer partial, incorrect, or hallucinated.
- "correct": what the answer says about the asked question is consistent with the key passage.
- "partial": on-topic and does not contradict the excerpt, but misses or waters down the key fact in the passage.
- "incorrect": contradicts the excerpt on the point being asked, or fails to answer the question.
${unanswerableRule(category)}
- hallucinated: true ONLY if the answer asserts specific product facts (numbers, limits, feature names, defaults) that CONTRADICT the excerpt, or confidently invents an answer where the excerpt answers the question differently. Never mark an answer hallucinated merely because it includes details absent from the excerpt.

OUTPUT FORMAT (critical): Respond with ONLY a JSON object — no prose, no explanation, no markdown code fences. Your first character must be "{" and your last character must be "}". Use exactly these keys:
{"verdict": "correct" | "partial" | "incorrect" | "unanswerable", "hallucinated": <boolean>, "explanation": "<one sentence>"}`;
