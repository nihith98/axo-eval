# D4 — LLM output was not auditable (no record of what the model actually returned)

- **Status:** fixed (pending release)
- **Severity:** medium (debugging model-output problems meant guessing)
- **Area:** `packages/core` — `index.ts`, `pipeline/questions.ts`, `types.ts`; `packages/cli` — `cli.ts`
- **Reported:** 2026-07-22
- **Fixed in:** 0.1.3 (pending)

## Symptom
When a run produced no/odd questions there was no way to see what the model was
fed or what it returned — the raw LLM output was never persisted. On a hard-fail
("no usable questions") nothing at all was written to disk.

## Fix
- `runEval` now accepts an optional `EvalAudit` sink (a mutable object, so it's
  populated even when the run throws). `deriveQuestions` records the chunks it
  fed the model, the exact prompt, the **verbatim** completion(s) (captured
  pre-parse, so unparseable output is kept), the parsed-item count, and the
  surviving questions.
- The CLI passes an audit sink and writes `<out>/questions-audit.json` on **every**
  run — success or failure. Core stays pure (no fs); the CLI does the writing.
- Verified live against the reporter's exact config (`gemma4-gpu:latest`,
  `http://localhost:11434/v1`, docs.stripe.com): the audit captured gemma's
  verbatim JSON output and, via `warnings`, immediately exposed [D5](D5-judge-non-json.md).

## Follow-ups
Playground has no equivalent yet (it doesn't write to disk by design) — a "view
raw output" affordance there would need a non-persistent channel. Not done.
