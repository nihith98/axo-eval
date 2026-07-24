# D12 — Deictic questions handicap the cold condition and inflate the grounding delta

- **Status:** fixed (pending release)
- **Severity:** low (biases the headline delta upward, but in the tool's "favorable" direction)
- **Area:** `packages/core` — `pipeline/prompts.ts` (question prompt), `pipeline/questions.ts` (validation)
- **Reported:** 2026-07-24 — 0.1.3 local-model run matrix (`E:\Fable5\eval_reports\0.1.3\`)
- **Fixed in:** 0.1.4 (pending)

## Fix (0.1.4)
`questionPrompt` takes an optional `productName` and, when known, instructs the model to name the
product explicitly (never "the API"/"the platform"). `productNameFromTitle()` derives that name from
the site title ("Stripe Documentation" → "Stripe"). As a backstop, `qualifyQuestion()` rewrites any
question that still omits the product and uses a deictic phrase ("How do I use the API?" → "…use
Stripe's API?"), leaving already-named or non-deictic questions untouched. Covered by
`test/questions.test.ts`.

## Symptom
Derived questions refer to "the API", "the Dashboard" without naming the product. The cold
condition (no context) can't know the subject, so its answers are generic or ask for clarification
and are judged incorrect — part of the cold→grounded delta is subject identification, not product
knowledge.

## Root cause
The question-derivation prompt asks for questions "answerable from the chunk alone" but never
requires the product to be named. Cold answers therefore face an under-specified question the
grounded condition doesn't (the grounding names the product implicitly), so the comparison is not
apples-to-apples.

## Evidence
- run-07 Q2 (cold): answer literally began "please specify which API you are referring to" →
  judged incorrect.
- run-08 Q2/Q3 (cold): "What standards does **the API** use…", "How long for **my first payout**…"
  → generic best-practice answers, judged incorrect for not naming Stripe specifics.
- These land disproportionately in the cold column, widening the delta.

## Proposed fix
1. **Require the product name in every question.** The site title is known at derivation time; add
   a prompt rule ("name the product explicitly; do not use 'the API'/'the Dashboard'") and a cheap
   regex/validation pass that rejects or rewrites deictic questions.
2. Optionally, **answerability validation** (shared with [D10]'s unanswerable verdict): confirm the
   quote actually answers the question before it enters the set.

## Related
- [D10] — the judge has no `unanswerable` escape, so these under-specified questions become false
  "incorrect" verdicts rather than being dropped.
