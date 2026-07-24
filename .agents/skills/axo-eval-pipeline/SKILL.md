---
name: axo-eval-pipeline
description: Use when modifying packages/core — the eval pipeline (ingestion, question derivation, cold/grounded runs, LLM-as-judge, scoring), LLM prompts, or provider clients in the AXO eval repo.
---

# AXO Eval Pipeline

## Overview

`runEval(config, deps)` in `packages/core/src/index.ts` orchestrates:
ingest → derive questions → dual-condition answers → judge → score → `EvalReport`.
Core is a pure library: no console, no `process.exit`, no env access outside the client factory.

## Pipeline stages & owners

| Stage | Module | Contract |
|---|---|---|
| Fetch pages | `ingest/fetcher.ts` | 15s timeout, honest UA `axo-eval/x.y`, max `maxPages` (default 25) |
| llms.txt | `ingest/llmstxt.ts` | Try `/llms-full.txt`, `/llms.txt` at origin root; parse markdown link lists |
| Sitemap fallback | `ingest/sitemap.ts` | Only if llms.txt yields no links |
| HTML→text | `ingest/extract.ts` | Strip script/style/nav/header/footer; keep headings, paragraphs, code, tables |
| Questions | `pipeline/questions.ts` | Chunks are round-robined across pages (≤3/page) so one long page can't monopolize the budget; llms.txt files are never content pages. Each question carries `sourcePassage` (verbatim quote, ≥40 chars or dropped), `sourceContext` (full chunk, judge context), `sourceUrl`. Attribution is by content — the chunk containing the quote wins over the model's claimed index. |
| Dual run | `pipeline/runner.ts` | Same question asked cold (no context) and grounded (grounding doc in system prompt) |
| Judge | `pipeline/judge.ts` | Grades vs the source excerpt (`sourceContext`, falling back to the passage) — never vs the judge's own knowledge. Extra detail beyond the excerpt is NOT penalized; hallucination = contradicting the excerpt or inventing the answer, not mere absence. |
| Score | `pipeline/score.ts` | accuracy = (correct + 0.5·partial) / graded; pure functions, no LLM |

## LLM rules

- **Provider-neutral by design**: all real models are served through the OpenAI-compatible Chat Completions standard (`llm/openai.ts`, fetch-based). The endpoint — OpenAI, Ollama, vLLM, OpenRouter, LiteLLM, Anthropic's compatibility endpoint, etc. — is selected by `LLM_BASE_URL`/`LLM_API_KEY` env, never by the model spec. Never reintroduce a provider SDK dependency.
- Every call goes through the `LlmClient` interface (`llm/client.ts`). Pipeline code never imports `openai.ts`/`mock.ts` directly; `createClient(spec)` resolves a bare model name (OpenAI-compatible) or `mock:<behavior>`; the legacy `openai:` prefix is stripped.
- Model defaults come from env only (`defaultModelFor(role)`: `LLM_TARGET_MODEL`/`LLM_QUESTION_MODEL`/`LLM_JUDGE_MODEL` → `LLM_MODEL`) — no hardcoded model names in core. `llm/` is the only place in core allowed to read env vars; treat empty-string env values as unset.
- Prompts are exported `const` templates in the module that uses them (testable, reviewable). Judge and question prompts demand JSON output; parse with `extractJson()` (strips fences, scans for first `{`/`[`), retry once on parse failure.
- Grounded condition uses `llms-full.txt` > `llms.txt` > concatenated extracted pages (set `report.groundingSource` accordingly).

## Failure policy

Degrade, don't abort: fetch/LLM failures drop that unit and append to `report.warnings`; an errored answer gets `error` set and is excluded from the denominator. Hard-fail only when ingestion produced zero usable content or zero questions derived.

## Cost guardrails

- Respect `config.maxQuestions` (default 12) and `maxPages` (default 25).
- Truncate grounding docs to `config.maxGroundingChars` (default 60k chars) — note truncation in warnings.
- Never add a per-page LLM call without a cap.

## Common mistakes

- Judging against model knowledge instead of the source passage → hallucinated "corrections". The judge prompt pins truth to the passage.
- Judging against the bare quote instead of the full chunk → every richer answer gets flagged hallucinated (this happened: headline-stub passages from llms.txt produced 12/12 false hallucinations).
- Letting the first fetched page fill the whole chunk budget → all questions attribute to one URL.
- Swallowing derivation failures behind a generic error — always surface the collected warnings in the hard-fail message.
- Reusing one `LlmClient` for judge and target when configs differ — always resolve separately.
- Counting errored answers in the accuracy denominator (deflates scores misleadingly).
