---
name: axo-eval-pipeline
description: Use when modifying packages/core — the eval pipeline (ingestion, question derivation, cold/grounded runs, LLM-as-judge, scoring), LLM prompts, or provider clients in the AXO eval repo.
---

# AXO Eval Pipeline

## Overview

`runEval(config, deps)` in `packages/core/src/index.ts` orchestrates:
ingest → derive questions → plan grounding → dual-condition answers → judge → score → `EvalReport`.
Core is a pure library: no console, no `process.exit`, no env access outside the client factory.

## Pipeline stages & owners

| Stage | Module | Contract |
|---|---|---|
| Fetch pages | `ingest/fetcher.ts` | 15s timeout, honest UA `axo-eval/x.y`, max `maxPages` (default 25) |
| llms.txt | `ingest/llmstxt.ts` | Try `/llms-full.txt`, `/llms.txt` at origin root; parse markdown link lists |
| Sitemap fallback | `ingest/sitemap.ts` | Only if llms.txt yields no links |
| HTML→text | `ingest/extract.ts` | Strip script/style/nav/header/footer; keep headings, paragraphs, code, tables |
| Chunking | `pipeline/questions.ts` (`chunkPages`) | Chunks round-robined across pages (`maxChunksPerPage`, default 3) so one long page can't monopolize the budget; candidates rejected when too short (`minChunkWords`), mostly link/label text (`maxLinkTextRatio`), or a near-duplicate of an already-kept chunk (`chunkSimilarityThreshold`, Jaccard on ≥4-char words) |
| Questions | `pipeline/questions.ts` (`deriveQuestions`) | Each question carries `sourcePassage` (verbatim quote, ≥`minQuoteChars`/40 or dropped), `sourceContext` (full chunk, judge context), `sourceUrl`, and a `category`. Attribution is by content — the chunk containing the quote wins over the model's claimed index. Deictic phrasing ("the API") is rewritten to name the product (`qualifyQuestion`, D12); product name comes from the page title or, failing that, the URL host (`productNameFromHost`, D15) |
| Grounding plan | `pipeline/grounding.ts` (`planGrounding`) | Chooses `full-context` (whole doc fits the budget) vs `navigated-retrieval` (each question grounded in the page its answer lives on) per `GroundingMode`; grounds in real page content, never the llms.txt link index (D6) |
| Dual run | `pipeline/runner.ts` | Same question asked cold (no context) and grounded (grounding doc in system prompt) |
| Judge | `pipeline/judge.ts` | Grades vs the source excerpt (`sourceContext`, falling back to the passage) — never vs the judge's own knowledge. Extra detail beyond the excerpt is NOT penalized; hallucination = contradicting the excerpt or inventing the answer, not mere absence. The "unanswerable" rule is scoped by question `category` (see Question categories below) |
| Score | `pipeline/score.ts` | accuracy = (correct + 0.5·partial) / graded; also aggregates `byCategory`; pure functions, no LLM |

## Question categories (diversity)

Beyond `direct` (answer stated plainly), the derivation prompt asks for a mix of
`semantic-stress` (plausible-but-wrong bait), `ambiguous` (missing a qualifier
the docs actually resolve), and `edge-case` (boundary condition the docs may or
may not state) — an all-`direct` set doesn't stress-test anything. `category` is
optional/defaulted to `'direct'`; a question model that ignores the field
produces an all-`direct` set and a warning is pushed (`byCategory` degrades to
one key, not a real breakdown). The judge's "unanswerable" criterion differs by
category: for `direct`, an excerpt that doesn't contain the answer is a
bad-question signal (excluded from scoring); for the other three, the excerpt
being silent on the specific asked detail is a *gradeable* outcome ("the docs
don't say" can be `correct`), not grounds for `unanswerable` — conflating the two
was the exact bug that inflated grounded accuracy to ~100% (see `prompts.ts`
`unanswerableRule`).

## Context-window budgeting (D9)

`pipeline/budget.ts` estimates tokens (`~4 chars/token`) and sizes every
completion so prompt + output coexist inside `config.contextTokens` — essential
for small local models (e.g. Ollama gemma at 4096) which otherwise silently
truncate the prompt or return an empty completion. `groundingBudgetChars` caps
the grounding doc to a fraction of the window (D13); `planCompletion` sizes
`max_tokens`; question derivation drops trailing chunks to fit
(`PROMPT_SAFE_FRACTION`) and pushes a warning when chunks were dropped. With no
`contextTokens` set, budgeting is a no-op (hosted frontier models).

## LLM rules

- **Provider-neutral by design**: all real models are served through the OpenAI-compatible Chat Completions standard (`llm/openai.ts`, fetch-based). The endpoint — OpenAI, Ollama, vLLM, OpenRouter, LiteLLM, Anthropic's compatibility endpoint, etc. — is selected by `LLM_BASE_URL`/`LLM_API_KEY` env, never by the model spec. Never reintroduce a provider SDK dependency.
- Every call goes through the `LlmClient` interface (`llm/client.ts`). Pipeline code never imports `openai.ts`/`mock.ts` directly; `createClient(spec)` resolves a bare model name (OpenAI-compatible) or `mock:<behavior>`; the legacy `openai:` prefix is stripped.
- Model defaults come from env only (`defaultModelFor(role)`: `LLM_TARGET_MODEL`/`LLM_QUESTION_MODEL`/`LLM_JUDGE_MODEL` → `LLM_MODEL`) — no hardcoded model names in core. `llm/` is the only place in core allowed to read env vars; treat empty-string env values as unset.
- Prompts are exported `const` templates in `pipeline/prompts.ts` (testable, reviewable, shared by derivation and judging). JSON-output prompts end on the schema instruction (last-instruction-wins on small models) and pin the first/last output character; parse with `extractJson()`/`extractJsonObjects()` (strips fences, tolerates concatenated/truncated/malformed envelopes), retrying once with `JSON_ONLY_RETRY` or, for an out-of-enum judge verdict, `VERDICT_RETRY`.
- Sampling is fully controllable per role: `targetTemperature` (unset = provider default — what real users get), `questionTemperature`/`judgeTemperature` (default 0, deterministic), and a shared `seed` (D11). `seed` is sent, not guaranteed: derivation has been observed to diverge under identical inputs on an OpenAI-compatible local endpoint (D16), so don't document or rely on it as reproducibility.
- Grounded condition uses `llms-full.txt` > `llms.txt` > concatenated extracted pages (set `report.groundingSource` accordingly); `report.groundingMode` records whether grounding was `full-context` or `navigated-retrieval`.

## Failure policy

Degrade, don't abort: fetch/LLM failures drop that unit and append to `report.warnings`; an errored answer gets `error` set and is excluded from the denominator. A judge verdict of `unanswerable` similarly excludes the answer from scoring (flagged via `AnswerResult.unanswerable`) without counting against the model. Hard-fail only when ingestion produced zero usable content or zero questions derived; on empty derivation output for a large prompt, retry with a shrunk chunk set before giving up (D14).

## Cost guardrails

- Respect `config.maxQuestions` (default 12) and `maxPages` (default 25).
- Truncate grounding docs to `config.maxGroundingChars` (default 60k chars), further capped by `contextTokens` when set — note truncation in warnings.
- Never add a per-page LLM call without a cap.

## Common mistakes

- Judging against model knowledge instead of the source passage → hallucinated "corrections". The judge prompt pins truth to the passage.
- Judging against the bare quote instead of the full chunk → every richer answer gets flagged hallucinated (this happened: headline-stub passages from llms.txt produced 12/12 false hallucinations).
- Applying the `direct`-question "unanswerable" rule to `semantic-stress`/`ambiguous`/`edge-case` questions → excerpt silence gets misgraded as unanswerable instead of a gradeable "docs don't say", silently dropping the hard questions and reinflating grounded accuracy.
- Letting the first fetched page fill the whole chunk budget → all questions attribute to one URL.
- Ignoring `contextTokens` when adding a new LLM call → works against hosted models, silently truncates/empties on small local ones.
- Swallowing derivation failures behind a generic error — always surface the collected warnings in the hard-fail message.
- Reusing one `LlmClient` for judge and target when configs differ — always resolve separately.
- Counting errored or `unanswerable` answers in the accuracy denominator (deflates scores misleadingly).
