# D8 — Question derivation is a single point of failure; recoverable JSON is discarded and kills the whole run

- **Status:** fixed (pending release)
- **Severity:** high (57% run-fatality on a small local model — the eval is unusable without babysitting)
- **Area:** `packages/core` — `pipeline/questions.ts`, `llm/client.ts` (`extractJson`)
- **Reported:** 2026-07-24 — 0.1.3 local-model run matrix (`E:\Fable5\eval_reports\0.1.3\`)
- **Fixed in:** 0.1.4 (pending)

## Fix (0.1.4)
`llm/client.ts` gained `extractJsonObjects()` — harvests every balanced top-level `{…}`
that parses, so concatenated arrays (`[{…}]\n,{…}]`) and truncated arrays yield all their
complete objects instead of just the first. `repairJsonDelimiters()` fixes smart quotes used
where a JSON delimiter belongs (`…fees?”,` → `…fees?",`), applied per-object so one bad object
costs only itself. `questions.ts` `parseQuestionItems()` takes whichever of the clean parse or
the salvage harvest yields more usable `{question,quote}` items; empty output now retries.
Covered by `test/extract-json.test.ts` and `test/questions.test.ts` (salvage cases).

## Symptom
Against `docs.stripe.com` with `gemma4-gpu:latest` (8B/Q4) filling all roles, **4 of 7 real runs
hard-failed** at question derivation with "No usable questions" / "returned a JSON object, not an
array" / "No parseable JSON found". Every failure is the single derivation LLM call — answering and
judging never hard-fail a run (they degrade per-question). Derivation is the pipeline's single
point of failure.

## Root cause
`extractJson` returns the **first** balanced JSON value that parses, and `questions.ts` requires
that one value to be the complete array. Small models routinely emit output that is *almost* valid:

1. **Concatenated arrays** — `[{q1}] ,{q2}] ,{q3}]`. First balanced value is a 1-element array;
   the rest is silently dropped. (Smoke run: asked 3, kept 1.)
2. **Unterminated array** — generation cut off mid-string. `balancedSlice` fails on the outer `[`,
   `extractJson` falls back to the first inner `{…}`, and `questions.ts` reports "returned a JSON
   object, not an array" — a misdiagnosis — then errors **without** consuming its retry (run-02:
   only 1 attempt recorded; 5 complete objects thrown away).
3. **One corrupt delimiter** — a smart quote `”` where a `"` was expected voids `JSON.parse` for
   the entire array; 6 otherwise-complete objects lost (run-05 attempt 2).
4. **Empty completion** — see [D9]; retry resends the *same* oversized prompt, so both attempts
   fail identically (runs 04/05/06).

In every case the model produced usable questions that the parser threw away wholesale.

## Evidence
- Failure taxonomy across the failed runs' derivation attempts: empty completion ×4,
  truncated-mid-generation ×3, smart-quote corruption ×1.
- run-02: raw output had 6 complete `{question,…}` objects (5 fully recoverable) → run died with 0.
- run-05 attempt 2: 6 complete objects, killed by `...fees?”, "chunkIndex"...`.
- Smoke run audit: `[{q1}]\n,{q2}]\n,{q3}]` → `parsedItemCount: 1`.
- Full raw outputs in each run's `questions-audit.json` under `E:\Fable5\eval_reports\0.1.3\`.

## Proposed fix
Make derivation salvage-first instead of all-or-nothing:
1. **Harvest every top-level `{…}` that parses and matches the schema** (`question` + `quote`),
   dropping only the individual bad object — never the whole batch. Also unwrap
   `{"questions":[…]}` wrappers.
2. **Targeted smart-quote repair**: replace `”`/`“` only where a JSON structural delimiter is
   expected (not inside string bodies — docs text legitimately contains curly quotes).
3. **Treat wrong-shape / empty output as retryable** (coordinate with [D9]'s prompt-shrink retry).
4. **Top-up call when yield < requested** using only the unused chunks — stabilizes question
   counts so cross-run comparison is meaningful.

Salvage alone converts three hard-failed runs into successes and triples the smoke-run yield, at
zero extra LLM cost.

## Related
- [D9] (context-window unawareness) is the upstream cause of the empty/truncated completions.
- [D2]/[D3] hardened `extractJson` and wrapper recovery for the *single-value* case; D8 is the
  *multi-object salvage* case those didn't cover.
