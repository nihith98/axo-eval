# I9 — Multi-model comparison mode not built

- **Status:** descoped
- **Priority:** low
- **Area:** `packages/cli`
- **Reported:** 2026-07-25 — Stripe docs testing session (`IMPROVEMENTS.md` §1a)
- **Shipped in:** —

## Finding
"We should maybe let the user pick the target model answering approach to make this more
realistic... Run multi-model comparisons to identify model-specific answer patterns."

## Analysis
Per-role model selection already exists and is verified working ([I1]) — this item is a CLI/UX
addition layered on top of an already-working capability, not a pipeline gap. Today a user gets the
same effect manually: run `axo-eval run <url> --target modelA`, then again with `--target modelB`,
and diff the two `report.json`s (now with [I3]'s `byCategory` breakdown making the diff more
informative than a single flat number).

## Why this wasn't built this pass
Out of scope for this pass — a genuinely new feature (multi-run orchestration, comparison-table
rendering) rather than a fix to something broken, and not requested as urgently as [I3]/[I4].

## Proposed next step
Add `--target-compare model1,model2,...` to the CLI: derive the question set once, run
`runDualConditions` + `judgeAnswers` once per listed target model against the same questions, and
render a comparison table (one row per model, columns = cold/grounded/delta, optionally broken out
by [I3]'s categories).

## Related
- [I1] — the underlying capability this would build on.
- [I2] — the deeper "how does each model reason" question this doesn't answer, only "which model
  scores higher."
