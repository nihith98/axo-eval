# Judge Parameter Audit

Action item from `IMPROVEMENTS.md` §1b: "What are the tradeoffs for various
parameters we have while judging the answers? Do we have to add any additional
parameters into the mix? Is the list of params comprehensive?"

## Current parameters

| Parameter | Where set | Default | What it controls |
|---|---|---|---|
| `judgeModel` | `EvalConfig.judgeModel` / `--judge` / `LLM_JUDGE_MODEL` | `LLM_MODEL` | Which model grades every answer. The single largest lever on judge reliability — nothing downstream can correct a bad grade from a weak judge. |
| `judgeTemperature` | `EvalConfig.judgeTemperature` / `--judge-temperature` | `0` | Sampling temperature for the grading call. `0` = deterministic/greedy, chosen for reproducibility (same report twice) over grading diversity. |
| `seed` | `EvalConfig.seed` / `--seed` | unset | Sampling seed, applied to every role including the judge. Only as deterministic as the provider's seed support (D11) — not guaranteed cross-provider. |
| `contextTokens` | `EvalConfig.contextTokens` / `--ctx` | unset (unconstrained) | Budgets the judge completion (`planCompletion`) so prompt + output fit a small model's window. Affects whether the judge's *explanation* gets truncated, not the verdict field itself (verdict comes first in the JSON so it survives truncation more often — a fragility, not a guarantee). |
| Retry policy (`JSON_ONLY_RETRY`, `VERDICT_RETRY`) | `judge.ts: gradeOne`, hardcoded | 2 attempts total | First attempt's failure mode picks the corrective: unparseable JSON gets the JSON-only nudge, valid-JSON-wrong-enum gets the verdict-specific nudge (D10). Not a config knob — hardcoded, always on. |
| Verdict enum | `judgePrompt` schema | `correct \| partial \| incorrect \| unanswerable` | The grading vocabulary itself. `unanswerable` is now category-scoped (see below) — it means different things for a `direct` question vs. a `semantic-stress`/`ambiguous`/`edge-case` one. |
| `hallucinated` | `judgePrompt` schema | boolean | Binary flag: answer contradicts or invents facts beyond the excerpt. No severity/confidence gradient. |
| Grading ground truth | `q.sourceContext ?? q.sourcePassage` | — | Not a tunable, but load-bearing: the judge grades against the *chunk*, never its own knowledge (skill doc: "Common mistakes"). |

## Tradeoffs, by parameter

- **`judgeModel`**: cheap/local judges are attractive for cost but the pipeline has
  no independent check on judge correctness — a wrong verdict from a weak judge
  is indistinguishable from a correct one in the report. The only existing
  safety net is the "0 graded" warning in `index.ts` (every judge call failed
  to parse), which catches total judge failure, not systematic bias.
- **`judgeTemperature=0`**: right default for reproducibility (a CI gate on
  `--min-score` needs the same input to give the same output), but it means
  there is exactly one grading attempt per answer — a borderline call gets
  whatever the greedy decode lands on, with no signal that it *was* borderline.
- **`seed`**: helps reproduce a specific run for debugging, doesn't help judge
  *accuracy* — orthogonal concern, correctly separated from `judgeTemperature`.
- **`contextTokens`**: necessary for small local judges (a 4096-token Ollama
  model silently truncates/empties otherwise, D9) but is a capacity constraint,
  not a quality one — doesn't make a small judge grade better, only prevents it
  from failing outright.
- **Retry policy**: recovers format failures (D8/D10), not substantive ones.
  A judge that confidently mis-grades a correct answer as incorrect never
  retries — the JSON was valid.

## Gap identified and fixed this pass

The verdict enum's `unanswerable` value was scoped identically regardless of
question type: "the excerpt doesn't contain the answer → exclude from
scoring." That's correct for a `direct` question (bad question, not a bad
answer — D10) but wrong for `semantic-stress`/`ambiguous`/`edge-case`
questions, which are deliberately generated to ask about points the excerpt
may not explicitly confirm. Left unscoped, every hard question the new
category work generates would grade `unanswerable` and get silently dropped
from the denominator by `scoreCondition` — reproducing the exact 100%-grounded
symptom `IMPROVEMENTS.md` opened with, now with category machinery on top of
it instead of underneath it. Fixed in `prompts.ts` (`unanswerableRule`): for
non-`direct` categories, "the docs don't specify" is now a gradeable
correct/incorrect outcome, and `unanswerable` is reserved for the excerpt
being about a different topic entirely.

## Is the parameter list comprehensive? Not fully — what's missing

**Judge reliability has no measurement.** Every parameter above tunes *how*
the judge is called; none of them tell you *whether the judge is right*. That
needs one of:

1. **A human-labeled eval set** — a small set of (question, answer, correct
   verdict) triples to compute judge precision/recall against. Not built:
   no such labeled set exists in this repo, and building one is a separate,
   larger effort (needs domain review per docs site, not a code change).
2. **N-sample self-consistency** — call the judge N times per answer with
   `judgeTemperature > 0` and varied `seed`, take the majority verdict, and
   report the *disagreement rate* as a judge-confidence signal alongside the
   score. This is buildable with existing plumbing (`judgeTemperature`,
   `seed` already thread through `judge.ts`) but was **not implemented this
   pass** — it multiplies judge-role LLM calls by N, which conflicts with the
   pipeline's cost-guardrail rule ("never add a per-page LLM call without a
   cap") without an explicit opt-in flag, and doing it well needs a decision
   on where the extra cost is spent (every answer, or just borderline ones).
   Recorded here as the concrete next step if judge reliability needs a real
   metric rather than the category breakdown proxy shipped this pass.

## Related: target model selection (IMPROVEMENTS.md §1a)

"User has no control over which target model answers questions" — already
false in this codebase: `--target`/`--judge`/`--question-model` CLI flags and
`EvalConfig.targetModel/questionModel/judgeModel` independently select a model
per pipeline role (`packages/cli/src/cli.ts`, `packages/core/src/index.ts`).
Verified working, not rebuilt. What's still missing is a *multi-model
comparison* mode (run the same eval across several target models, print a
comparison table) — a CLI/UX addition on top of an already-working capability,
out of scope for this pass (see `improvements/I9-multi-model-comparison-mode.md`).
