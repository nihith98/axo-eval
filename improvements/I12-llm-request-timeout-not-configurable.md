# I12 — The LLM request timeout is not configurable, and derivation exceeds it on slow hardware

- **Status:** open
- **Priority:** medium (reduced from high 2026-08-03 — per-chunk derivation removed the request-size scaling that made the failure reachable at ordinary settings; the missing knob remains)
- **Area:** `packages/core` — LLM client request timeout; question derivation batching
- **Reported:** 2026-08-01 — external eval-harness test suite, axo-eval 0.1.5 via Ollama
- **Shipped in:** —

## Finding

The client aborts any completion after a fixed 120 s (`AbortSignal.timeout(12e4)`), and no
CLI flag or environment variable changes it. Question derivation issues **one call for the
whole batch**, so the request's cost scales with chunk count × requested questions.

On a 6 GB consumer GPU running a ~4B-class local model, a 4-chunk / 6-question derivation
does not finish inside the budget. The abort surfaces as:

```
Question derivation produced no usable questions.
Cause: Question derivation failed: The operation was aborted due to timeout
```

— that is, a **hard run failure**, not a degraded result. Dropping to 3 chunks / 4
questions completed reliably on the same hardware, so the boundary sits inside the range
of configurations a local user would reasonably pick.

### Still whole-batch in 0.1.6

Re-checked 2026-08-01 against **0.1.6**: derivation still issues one call for the whole batch.
The audit for a 3-chunk run records a single derivation attempt, not one per chunk, so the
per-chunk derivation floated under "Proposed next step" below is not yet in a released build
and the request-size scaling described above is unchanged.

At 3 chunks / 4 questions the run completed in ~2.5 min on a 6 GB card, well inside the 120 s
per-call budget — so this is not a report of a new failure, only confirmation that the shape
which makes the failure reachable is still present. The workaround remains: keep the
derivation batch small enough that one call fits.

### Reconciled 2026-08-03 — half of this is now fixed, the knob is not

`feat/question-generation-per-chunk` merged. Derivation now issues **one call per chunk**, each
asking for one question (`SINGLE_QUESTION_MAX_TOKENS` = 512), so the request size no longer
scales with chunk count × requested questions — the specific 4-chunk / 6-question failure above
is not reachable in that form, and a chunk that does time out costs one question (`call-failed`
outcome) instead of the run.

What is unchanged: `AbortSignal.timeout(120_000)` is still hardcoded in
`packages/core/src/llm/openai.ts`, and no flag or environment variable moves it. Hardware slow
enough that a *single* ~512-token completion exceeds 120 s still hard-fails with no knob. The
item stays open at reduced priority; only the batching half was addressed.

## Analysis

Two aggravating factors make this worse than a slow-machine annoyance:

1. **Model residency decides the outcome.** On an identical configuration, the first run
   after the model was evicted from VRAM timed out during derivation while the immediately
   following run — same flags, same corpus, warm model — succeeded. Whether a run
   survives depends on machine state rather than on its inputs, so failures look
   intermittent and unattributable.
2. **It hits the intended audience hardest.** `--preset local-small` exists for exactly
   the small-context, slow local models that are most likely to exceed a fixed 120 s
   budget on a whole-batch prompt. The default is tuned for hosted frontier endpoints,
   where 120 s is generous.

This is filed as an improvement rather than a defect because nothing behaves *incorrectly*
— the timeout fires as written and the failure is reported honestly. What is missing is a
way to configure it, and a derivation shape that degrades instead of aborting.

## Proposed next step

Smallest useful change: `--request-timeout <ms>` (and/or an environment variable), so a
local user can trade wall clock for completion.

Better, and complementary: derive per chunk rather than per batch, so each request is
bounded and a slow model loses one chunk's questions instead of the entire run. Sizing the
timeout from the already-computed completion budget (`planCompletion`) would let the
default scale itself rather than needing to be set.

A warm-up completion before the first real call would also remove the residency effect in
(1), at the cost of one trivial request per run.

## Related

- [D9] — the context budgeting that decides how many chunks reach the derivation prompt,
  and therefore how large that single request gets.
- [D14] — shrink-on-empty recovery; the same "one big derivation call" shape is what makes
  both this and D14 reachable.
