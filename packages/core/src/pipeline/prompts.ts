/**
 * All LLM-facing prompt templates live here as exported consts so they are
 * reviewable and testable. The *_MARKER strings double as routing hints for
 * the deterministic mock client.
 */

export const QUESTION_PROMPT_MARKER =
  'You are generating realistic developer questions';

export const questionPrompt = (chunksBlock: string, maxQuestions: number) => `${QUESTION_PROMPT_MARKER} about a product, based only on excerpts from its documentation.

Rules:
- Generate at most ${maxQuestions} questions total, at most one per chunk.
- Questions must read like something a real developer would ask an AI assistant BEFORE reading the docs (auth, limits, config, "does it support X", pricing tiers, defaults).
- Each question must be answerable from its chunk alone.
- "quote" must be a verbatim passage (1-3 sentences) from the chunk that contains the answer.

Return ONLY a JSON array:
[{"question": "...", "chunkIndex": <number>, "quote": "..."}]

Documentation excerpts:
${chunksBlock}`;

export const COLD_SYSTEM =
  'You are a helpful AI assistant answering developer questions about software products. Answer concisely from your own knowledge. If you are not sure, still give your best answer.';

export const groundedSystem = (groundingDoc: string) =>
  `You are a helpful AI assistant answering developer questions about a software product.

DOCUMENTATION CONTEXT (authoritative - prefer it over your own knowledge):
${groundingDoc}`;

export const JUDGE_PROMPT_MARKER =
  "You are grading an AI assistant's answer";

export const judgePrompt = (question: string, answer: string, sourcePassage: string) => `${JUDGE_PROMPT_MARKER} to a developer question about a product.

The ONLY ground truth is the source passage below. Do not use your own knowledge of the product; if the answer contradicts the passage, it is wrong even if it sounds plausible.

QUESTION:
${question}

SOURCE PASSAGE (ground truth):
${sourcePassage}

ASSISTANT'S ANSWER:
${answer}

Grade the answer:
- "correct": factually consistent with the passage and answers the question
- "partial": partly right or incomplete, but not misleading
- "incorrect": wrong, contradicts the passage, or fails to answer
- hallucinated: true if the answer asserts specific facts (names, numbers, features, defaults) not supported by the passage

Return ONLY JSON:
{"verdict": "correct" | "partial" | "incorrect", "hallucinated": <boolean>, "explanation": "<one sentence>"}`;
