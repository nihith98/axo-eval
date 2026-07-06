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
| Questions | `pipeline/questions.ts` | Each question carries `sourcePassage` + `sourceUrl`; cheap model |
| Dual run | `pipeline/runner.ts` | Same question asked cold (no context) and grounded (grounding doc in system prompt) |
| Judge | `pipeline/judge.ts` | Grades answer vs `sourcePassage` only — never vs the judge's own knowledge |
| Score | `pipeline/score.ts` | accuracy = (correct + 0.5·partial) / graded; pure functions, no LLM |

## LLM rules

- Every call goes through the `LlmClient` interface (`llm/client.ts`). Pipeline code never imports `anthropic.ts`/`openai.ts` directly; `createClient(spec)` factory resolves `anthropic:<model>`, `openai:<model>`, `mock:<behavior>`.
- Default models: questions `claude-haiku-4-5-20251001`, judge `claude-sonnet-5`, target configurable.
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
- Reusing one `LlmClient` for judge and target when configs differ — always resolve separately.
- Counting errored answers in the accuracy denominator (deflates scores misleadingly).
