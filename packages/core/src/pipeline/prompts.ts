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

export const judgePrompt = (
  question: string,
  answer: string,
  sourcePassage: string,
  sourceContext?: string,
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
- hallucinated: true ONLY if the answer asserts specific product facts (numbers, limits, feature names, defaults) that CONTRADICT the excerpt, or confidently invents an answer where the excerpt answers the question differently. Never mark an answer hallucinated merely because it includes details absent from the excerpt.

Return ONLY JSON:
{"verdict": "correct" | "partial" | "incorrect", "hallucinated": <boolean>, "explanation": "<one sentence>"}`;
