# D10 — Judge quality at small scale: out-of-enum verdicts, rubric violations, no unanswerable escape, degenerate answers scored

- **Status:** fixed (pending release)
- **Severity:** medium (distorts the accuracy signal the tool exists to produce)
- **Area:** `packages/core` — `pipeline/judge.ts`, `pipeline/prompts.ts`, `pipeline/runner.ts`
- **Reported:** 2026-07-24 — 0.1.3 local-model run matrix (`E:\Fable5\eval_reports\0.1.3\`)
- **Fixed in:** 0.1.4 (pending)

## Fix (0.1.4)
`judge.ts` `normalizeVerdict()` maps case/punctuation variants ("Correct." → correct) and, on an
out-of-enum verdict, retries with the verdict-specific `VERDICT_RETRY` corrective instead of the
JSON-format one. A new `unanswerable` verdict sets `AnswerResult.unanswerable` and is excluded from
the scoring denominator (`score.ts`), with a per-question warning surfaced by `index.ts`. The runner
guards against degenerate answers (< 15 chars, e.g. "The"): it retries once, then sets `error` so the
artifact is excluded rather than scored. Covered by `test/judge.test.ts`, `test/score.test.ts`,
`test/runner.test.ts`.

**Not fixed (deferred):** the extra-detail hallucination *judgement* itself (an 8B model over-flagging
answers that add detail beyond the excerpt) is a live-model quality limit, not a code bug — the
prompt reinforces the rule, but the honest remedy is splitting the judge into binary checks, tracked
as a follow-up.

## Symptom
When an 8B model plays judge, several failure modes corrupt scores: it emits verdicts outside the
enum, flags extra detail as hallucination against the explicit rubric, has no way to reject a bad
question, and grades infrastructure artifacts (near-empty answers) as genuine model errors.

## Root cause & evidence
1. **Out-of-enum verdict drops the answer.** run-01 Q7: verdict `"interpretive"` → the retry
   appends `JSON_ONLY_RETRY`, which corrects *JSON formatting*, not the enum violation → both
   attempts fail → answer excluded from scoring with a warning.
2. **Extra-detail hallucination flag** (rubric violation). run-01 Q4 grounded: the answer contained
   the passage's facts *plus* more items from the same page and was judged incorrect+hallucinated —
   in direct violation of the prompt's "extra detail does NOT make an answer hallucinated" caveat.
   An 8B judge doesn't reliably honor subtle rubric caveats.
3. **No "unanswerable" escape.** run-03 Q5: the judge's own explanation admitted the passage
   "provides no rules whatsoever" on the asked question — then graded the answer incorrect+
   hallucinated anyway. A bad derived question ([D12]/answerability) is scored as a model failure.
4. **Degenerate answers scored as real.** run-01 Q8 grounded answer was literally `"The"` (3 chars)
   and counted as a genuine `incorrect`. An infra artifact shouldn't count against the model.

## Proposed fix
1. **Verdict-specific corrective / fuzzy mapping** — on out-of-enum, re-ask with "verdict must be
   exactly one of correct|partial|incorrect", and/or conservatively map obvious synonyms.
2. **Split judging into two binary calls** for small models — "is the key fact present/contradicted?"
   and "does anything contradict the excerpt?" — instead of one nuanced rubric. Small models handle
   binary checks far more reliably than graded rubrics with exceptions.
3. **Add an `unanswerable` verdict** that drops the question from the denominator and flags
   derivation quality (feeds [D12]).
4. **Degenerate-answer guard** in the runner — detect sub-threshold answers (e.g. <20 chars),
   retry once, else set `answer.error` so they're excluded from scoring rather than judged.

## Related
- [D12] — deictic/unanswerable questions are the upstream cause of some false "incorrect" verdicts.
- [D5] (shipped 0.1.3) hardened judge JSON output; D10 is about verdict *semantics*, not format.
