# I1 — Target model selection is already available

- **Status:** verified (already implemented)
- **Priority:** n/a — not a gap
- **Area:** `packages/cli/src/cli.ts`, `packages/core/src/index.ts`, `packages/core/src/types.ts`
- **Reported:** 2026-07-25 — Stripe docs testing session (`IMPROVEMENTS.md` §1a)
- **Verified in:** current `main` (no change needed)

## Finding
The testing notes assumed "User has no control over which target model answers questions" and
proposed adding target-model selection to the eval run.

## Analysis
False as of this repo state. `EvalConfig.targetModel` / `questionModel` / `judgeModel`
(`packages/core/src/types.ts`) already let each pipeline role resolve to an independent model, and
the CLI already exposes this as `--target <model>`, `--judge <model>`, `--question-model <model>`
(`packages/cli/src/cli.ts`), each independently overridable and falling back to
`LLM_TARGET_MODEL` / `LLM_JUDGE_MODEL` / `LLM_QUESTION_MODEL` / `LLM_MODEL` env vars. Verified by
reading both files; nothing was rebuilt.

## What's still actually missing
Two related but distinct gaps remain open:
- **[I2]** — visibility into *how* a model approaches/reasons about a question, not just whether
  the final verdict is correct.
- **[I9]** — a *multi-model comparison* mode (run the same eval across several target models,
  print a comparison table) is a CLI/UX feature layered on top of this already-working capability,
  not a pipeline gap. Not built.

## Related
- [I2] — deeper "how does the model approach this" question, unaddressed.
- [I9] — multi-model comparison mode, descoped.
- [I10] — benchmarking task that depends on this capability (already unblocked, just needs a live run).
