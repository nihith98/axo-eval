# D2 — Question derivation crashes on non-JSON preamble from small local models

- **Status:** fixed (0.1.2) — `extractJson` now scans for the first *parseable* balanced
  JSON value (string-aware), skipping bracket-shaped prose like `[Dashboard]`; the retry
  appends a JSON-only corrective reprompt. See `packages/core/src/llm/client.ts`.
- **Severity:** high (makes real (non-mock) runs against small local models unusable)
- **Area:** `packages/core` — `llm/client.ts` (`extractJson`), `pipeline/questions.ts`, `llm/openai.ts`
- **Reported:** 2026-07-22, Ollama `gemma4-gpu:latest` against https://docs.stripe.com/
- **Fixed in:** 0.1.2

## Symptom
```
Error: Question derivation produced no usable questions.
Cause: Question derivation failed: Unexpected token 'D', "[Dashboard]"... is not valid JSON
```
Ingestion succeeds (25 pages fetched), then derivation hard-fails while parsing the
question model's output.

## Repro
```
npx axo-eval run https://docs.stripe.com/ --base-url http://localhost:11434/v1 --target gemma4-gpu:latest
```
(No `--mock`; question model = target model = a small local Ollama model.)

## Suspected cause
Two compounding issues:
1. **`extractJson` is too naive**. It grabbed the *first* `[` or `{` in the output and the
   *last* matching bracket, then `JSON.parse`d the slice. When the model prefaces its answer
   with prose that contains a markdown link label — Stripe docs are full of `[Dashboard]`,
   `[API keys]`, etc. — the first `[` is inside that prose, not the JSON array, so the slice
   starts with `[Dashboard]…` and parse dies on the `D`.
2. **No JSON mode is requested**. The request sent no `response_format` and no temperature
   control, so small models (gemma 4B) freely wrap the JSON in explanatory prose. Large hosted
   models usually don't, which is why this only shows up on local setups.
3. **The retry is a no-op**. The two attempts sent the *identical* prompt — the second try had
   no corrective "return only JSON" signal, so a model that prosed once prosed again.

## Fix
- Hardened `extractJson` to scan for a *balanced, parseable* JSON value (bracket-depth scan,
  skip brackets inside strings; try candidates until one parses) instead of first-bracket…last-bracket.
- On parse failure, retry with a corrective reprompt (`JSON_ONLY_RETRY`) rather than resending
  the same prompt.
- (Later, under [D5](D5-judge-non-json.md)) an optional OpenAI-standard `response_format`
  (`jsonMode`) capability was added to the client, with graceful fallback.
