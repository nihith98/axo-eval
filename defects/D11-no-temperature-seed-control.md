# D11 — No temperature/seed control: nondeterministic judge and coin-flip derivation

- **Status:** fixed (pending release)
- **Severity:** medium (undermines reproducibility and makes derivation failures stochastic)
- **Area:** `packages/core` — `llm/openai.ts` (request body), `llm/client.ts` (`CompleteParams`), config
- **Reported:** 2026-07-24 — 0.1.3 local-model run matrix (`E:\Fable5\eval_reports\0.1.3\`)
- **Fixed in:** 0.1.4 (pending)

## Fix (0.1.4)
`CompleteParams` gained `temperature` and `seed`; `openai.ts` sends each only when defined —
guarding on `undefined`, so `temperature: 0` is transmitted (deterministic), not dropped as falsy.
Question derivation and judging default to temperature 0; the target model stays at the provider
default (what a real user experiences) unless `--target-temperature` is set. New CLI flags
`--target-temperature` / `--judge-temperature` / `--question-temperature` / `--seed` and matching
`EvalConfig` fields. Covered by `test/openai-client.test.ts`, `test/questions.test.ts`,
`test/judge.test.ts`, `test/runner.test.ts`, `test/parse-args.test.ts`.

**Deferred:** `--repeats N` with median/spread reporting (statistical trust) remains a follow-up.

## Symptom
Identical configs produce different outcomes run-to-run — including flipping between hard-fail and
success at question derivation — and grounded scores wobble on repeat runs.

## Root cause
`OpenAiCompatClient.complete` never sends `temperature` or `seed` in the request body, so every role
inherits the model/server default. For `gemma4-gpu:latest` that default is **temperature 1.0**
(Modelfile), applied even to the judge and question-derivation calls, which should be as
deterministic as possible.

## Evidence
- run-02 and run-06 are the **exact same config**; both failed but with different signatures, while
  run-03 (same chunk sizing) passed — derivation success at ~12k-char prompts is a lottery.
- run-07 vs run-08 (identical safe preset): same yield (5) and cold (50%), but grounded 100% vs 90%
  — one question's verdict flipped.
- `model-info.json`: `temperature 1`, `top_p 0.95`, `top_k 64`.

## Proposed fix
1. **Send `temperature` explicitly per role.** Default judge and question-derivation to 0–0.2;
   leave the target model at provider default (that's the experience real users get). Expose
   `--judge-temperature`, `--question-temperature`, `--target-temperature`.
2. **Send `seed` when supported** (OpenAI-compat standard field; Ollama honors it) for reproducible
   runs; surface it in the report/audit.
3. **`--repeats N` with median + spread reporting** — single-run scores over a 5–8 question sample
   with a temp-1.0 judge have wide error bars; the report should state `n` and warn when graded < ~10.

## Related
- [D9] — low temperature makes near-boundary derivation deterministic; together they turn the
  coin-flip into reliable behavior.
- [D8] — fewer stochastic malformations to salvage once derivation runs cool.
