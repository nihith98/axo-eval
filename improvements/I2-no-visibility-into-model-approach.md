# I2 — No visibility into *how* a model approaches/reasons about a question

- **Status:** open — no design yet
- **Priority:** low (research question, not yet actionable)
- **Area:** none identified — would need new `EvalReport` fields or a different data source entirely
- **Reported:** 2026-07-25 — Stripe docs testing session (`IMPROVEMENTS.md` §1a)
- **Shipped in:** —

## Finding
"No evaluation of *how* the target model approaches problem-solving (strategy/traversal pattern).
Different models may use different reasoning approaches — currently not captured. Unclear if
answer approach is model-specific or algorithm-specific."

## Analysis
The pipeline (and the `EvalReport` schema) only ever captures the *verdict* on a finished answer —
`correct` / `partial` / `incorrect` plus a `hallucinated` flag — never *how* the model arrived at
it. There isn't an agentic tool-use loop to trace here (target models are asked directly, cold or
grounded, in one completion each — see `pipeline/runner.ts`), so "approach" would have to mean
something else: grading the model's stated reasoning, or classifying answer *style* across models.

Two possible directions, neither scoped or designed:
1. Prompt models to show reasoning and have the judge grade the reasoning path, not just the final
   answer — needs a rubric for what a "good approach" looks like, which doesn't exist and would
   vary per docs site.
2. Cluster/compare answer *style* across models on the same question set (already possible today
   by running the eval once per `--target`, see [I9]) without claiming to grade the approach itself.

## Why this wasn't built this pass
No concrete, buildable next step exists without a product/design decision on what "approach
quality" means operationally. Speculative work here risks inventing a rubric nobody asked for;
recorded as open rather than attempted.

## Related
- [I1] — target model selection (the mechanism this would build on) is already shipped.
- [I9] — multi-model comparison mode; a cheaper, already-buildable partial answer to "is this
  model-specific" without solving the deeper "how does it reason" question.
