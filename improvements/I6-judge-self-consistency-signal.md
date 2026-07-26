# I6 — Judge reliability signal (N-sample self-consistency) not built

- **Status:** open — documented, not implemented
- **Priority:** medium
- **Area:** `packages/core` — `pipeline/judge.ts`
- **Reported:** 2026-07-25 — identified during the [I5] judge parameter audit
- **Shipped in:** —

## Finding
[I5]'s audit concludes no existing parameter measures judge *correctness*, only how the judge is
invoked. The concrete, buildable signal it proposes: call the judge N times per answer with
`judgeTemperature > 0` and a varied `seed`, take the majority verdict, and report the
**disagreement rate** as a judge-confidence signal alongside the score.

## Analysis
The plumbing already exists — `judgeTemperature` and `seed` already thread through `judge.ts` for
exactly this purpose (determinism control, D11). What's missing is the loop and the aggregation,
plus a decision on where the extra cost goes.

## Why this wasn't built this pass
Multiplies judge-role LLM calls by N, which conflicts with the pipeline's cost-guardrail rule
("never add a per-page LLM call without a cap") unless it's an explicit opt-in. Also needs a design
call: sample every answer, or only ones near a grading boundary? Recorded as the concrete next step
rather than attempted speculatively.

## Proposed next step
Add an opt-in `--judge-samples N` (default 1 = current, unchanged behavior). When `N > 1`, grade
each answer `N` times, take the majority verdict, and add a `disagreementRate` field to
`ConditionScore` (additive, same pattern as [I3]'s `byCategory`).

## Related
- [I5] — the audit that identified this gap.
- [I4] — a different judge-reliability fix (category-scoped `unanswerable`) that *was* built this
  pass; this is the parameter-level signal that wasn't.
