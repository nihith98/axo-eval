# D3 — "No usable questions" is opaque when the model returns off-schema JSON

- **Status:** fixed (pending release)
- **Severity:** medium (turns a diagnosable model-output problem into a dead end)
- **Area:** `packages/core` — `pipeline/questions.ts`, `index.ts`
- **Reported:** 2026-07-22, Ollama `gemma4-gpu:latest` via the playground against https://docs.stripe.com/
- **Fixed in:** 0.1.3 (pending)

## Symptom
```
error: Question derivation produced no usable questions.
```
No `Cause:` appended. Fetch, chunking, the LLM call, and JSON parsing all
succeeded — but every candidate was dropped **silently**, so the user has no
way to tell why.

## Suspected cause
`deriveQuestions` requires each item to have both a `question` and a `quote`
field and drops anything else with no warning. Small/instruction-weak models
return parseable JSON that doesn't match the schema — an empty array, a wrapper
object (`{ questions: [...] }`), or items with differently-named fields
(`{ q, answer }`). All three produced zero questions and zero explanation, and
the hard-fail message's `causes` filter didn't cover this path either.

## Fix
- `deriveQuestions` now recovers the common wrapper shape (first array-valued
  property of an object) and, when it still keeps zero items, pushes a warning
  naming the actual keys it saw (`saw keys: q, answer`) or that the result
  wasn't an array.
- `index.ts` cause filter broadened to surface any `Question derivation …`
  warning in the thrown error.
- Tests added for the wrong-field-names and wrapper-object cases.

## Note for the user hitting this
The underlying issue is model capability: a 4B model is a weak question
**deriver**. Keep gemma as the `--target` (the model under test) but point the
**question/judge** roles at a stronger instruct model.
