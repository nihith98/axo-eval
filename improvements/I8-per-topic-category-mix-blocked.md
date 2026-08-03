# I8 — Per-topic question diversity blocked by the one-question-per-chunk rule

- **Status:** descoped
- **Priority:** medium
- **Area:** `packages/core` — `pipeline/prompts.ts` (`singleQuestionPrompt`), `pipeline/questions/derive.ts`
- **Reported:** 2026-07-25 — Stripe docs testing session (`IMPROVEMENTS.md` §Priority 2)
- **Shipped in:** —

## Finding
"Diversify questions per topic: Increase question count per topic; Ensure mix of question types for
each topic."

## Analysis
`questionPrompt` still says "at most one question per chunk," and a chunk is this pipeline's
working definition of a topic. [I3] diversifies categories **across** topics (chunk-to-chunk
cycling), never **within** one — a single chunk still yields exactly one question of exactly one
category, so "mix of question types for each topic" isn't met even though "expand question
categories" is.

Relaxing the per-chunk cap to allow 2–3 questions per chunk (one per category) needs care:
- interacts with the D9 prompt/completion token budget — more output per chunk means either a
  smaller chunk set or a larger completion budget, and small local models are the ones this budget
  logic exists to protect;
- interacts with the existing question-text dedup logic in `questions.ts`, which currently treats
  near-identical questions on the same chunk as duplicates (repeated-boilerplate protection) —
  multiple *legitimately different* questions on one chunk need a different dedup signal than "same
  normalized text."

> **Reconciled 2026-08-03** against the per-chunk derivation merge. The named files no longer
> exist: `questionPrompt` is now `singleQuestionPrompt` and `questions.ts` is the `questions/`
> module (`derive.ts` holds the loop, `chunking.ts` the dedup). The cap is now *structural*, not a
> prompt instruction — derivation issues one call per chunk asking for one question of one
> assigned category, so "N categories per chunk" means N calls per chunk (or one call asking for
> N), and the cost estimate above must be redone on that shape. Near-duplicate dropping
> (`chunkSimilarityThreshold`, Jaccard) already landed, so the dedup half of the concern is
> partly paid — but it now compares *chunks*, and multiple questions per chunk would still need a
> question-level signal.

## Why this wasn't built this pass
Flagged explicitly rather than left silently unaddressed under an otherwise-complete-looking
"question generation diversity" heading ([I3]).

## Proposed next step
Prototype "up to N categories per chunk" behind an opt-in, and measure prompt-token growth via
`scripts/prompt-eval.mjs` on a small local model before defaulting it on.

## Related
- [I3] — the category system this is the "within one topic" half of.
