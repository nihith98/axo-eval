# I5 — Judge parameter audit

- **Status:** shipped (pending release)
- **Priority:** high
- **Area:** repo root — `JUDGE_PARAMETER_AUDIT.md`
- **Reported:** 2026-07-25 — Stripe docs testing session (`IMPROVEMENTS.md` §1b)
- **Shipped in:** 0.1.5 (pending)

## Fix (0.1.5)
`JUDGE_PARAMETER_AUDIT.md` documents every current judge-role parameter (`judgeModel`,
`judgeTemperature`, `seed`, `contextTokens`, the hardcoded retry policy, the verdict enum, the
`hallucinated` flag) with its tradeoffs, and answers the "is the list comprehensive?" question
directly: no — every parameter tunes *how* the judge is called, none of them measure *whether the
judge is right*. The audit:
- names the `unanswerable`-scoping gap found and fixed as [I4],
- confirms target-model-selection ([I1]) was already shipped, not rebuilt,
- documents N-sample self-consistency as the concrete next step for judge reliability, not
  implemented this pass (see [I6]).

## Finding
"Is the judge model able to evaluate the answers accurately? What are the tradeoffs for various
parameters we have while judging the answers? Do we have to add any additional parameters into the
mix? Is the list of params comprehensive?"

## Analysis
Judge reliability has no measurement mechanism in this pipeline. The only existing safety net is
the top-level "0% because 0 graded" warning in `index.ts`, which catches total judge failure (every
call returned unparseable output), not systematic bias or a weak judge confidently mis-grading
answers. Building a real reliability signal needs either a human-labeled eval set (out of scope —
a separate, larger effort) or N-sample self-consistency, which is buildable with existing plumbing
but wasn't attempted this pass (see [I6]).

## Related
- [I1] — target model selection, confirmed already shipped by this audit.
- [I4] — the concrete scoping gap this audit surfaced and that got fixed.
- [I6] — the follow-up signal (self-consistency) this audit recommends but doesn't build.
