# D5 — Judge returns non-JSON on small local models, silently zeroing the score

- **Status:** fixed (pending release)
- **Severity:** high (whole run scores 0/0 with no obvious cause)
- **Area:** `packages/core` — `pipeline/judge.ts`, `pipeline/prompts.ts`, `llm/openai.ts`, `index.ts`
- **Reported:** 2026-07-22 — surfaced by the new audit trail (see [D4](D4-llm-output-not-auditable.md)) during a live
  `gemma4-gpu:latest` run against https://docs.stripe.com/
- **Fixed in:** 0.1.3 (pending)

## Symptom
A run completes but every answer is ungraded:
```
Cold (no context):   0.0%   (0✓ 0~ 0✗, 0 hallucinations)
Grounded (llms.txt): 0.0%   (0✓ 0~ 0✗, 0 hallucinations)
```
The audit's `warnings` reveal the real cause:
```
Q1 (cold): Judging failed: No JSON found in LLM output
Q1 (grounded): Judging failed: No parseable JSON found in LLM output
```
Errored answers are (correctly) excluded from the denominator, so `graded` hits 0
and the score is a meaningless 0%.

## Suspected cause
Same class of problem as [D2](D2-derivation-json-crash.md) but in the **judge** stage: a
small/instruction-weak model returns prose (or an explanation) instead of the JSON verdict
the judge prompt asks for, and `extractJson` finds nothing to parse. The judge call had no
JSON-only corrective retry (unlike question derivation), and — once prose-wrapping was fixed —
its 512-token cap truncated verbose verdicts mid-JSON.

## Fix
- The judge now retries with a **JSON-only corrective reprompt** on parse failure
  (`JSON_ONLY_RETRY` in `prompts.ts`, shared with question derivation) — previously
  both attempts sent the identical prompt, so a model that prosed once prosed again.
- Both JSON prompts were **restructured for strict JSON**: the output instruction
  comes last (recency) and pins the envelope ("only JSON, no prose, no fences,
  first char must be `{`/`[`").
- The **judge token cap was raised 512 → 1024**. Once prose-wrapping was fixed, the
  remaining judge parse failures were verbose verdicts *truncated* mid-JSON at 512.
- `index.ts` now emits a **top-level warning** when a condition grades 0 of N answers,
  so a meaningless 0% names its cause instead of reading as "the model got everything wrong".
- A `jsonMode` client capability was added (OpenAI-standard `response_format`, with
  graceful fallback for endpoints that reject it) but is **deliberately not forced** in
  the pipeline — the eval showed it *regresses* Ollama-served small models (more empty
  responses, lower schema adherence). It stays available for hosted endpoints.

## Measured improvement (gemma4-gpu via `scripts/prompt-eval.mjs`, n=6)
| role | raw strict-JSON: naive → hardened | tolerant | schema |
|---|---|---|---|
| question generation | 0% → **100%** | 100% | 100% |
| judging (@1024 tokens) | 0% → **100%** | 100% | 100% |

**Verified end-to-end** against the reporter's exact config (`gemma4-gpu:latest`, all
roles): judging went from the original **0/4 graded (silent 0%)** to fully gradeable.
Residual per-answer flakiness (occasional empty response from a 4B model) is surfaced
as a warning and excluded from the denominator, not silently zeroing the run.

## Coverage
- `packages/core/test/prompt-robustness.test.ts` — deterministic eval replaying the
  messy output styles small models emit (fences, prose preamble, bracket-shaped labels,
  trailing chatter, wrapper objects, prose-then-JSON) and asserting 100% recovery for
  generation and judging, plus graceful failure on the unrecoverable case.
- `packages/core/test/openai-client.test.ts` — the `response_format` send + graceful-fallback branch.
- `scripts/prompt-eval.mjs` — live counterpart (not in CI): measures raw/tolerant/schema
  JSON rates for each role against a real endpoint, naive vs. hardened prompt vs. hard+json.

## Mitigation for the strongest results
For best accuracy keep gemma as `--target` (the model under test) but point the
**judge** role at a stronger instruct model (`--judge`).
