# Improvements Backlog

Index of proposed improvements and tracked enhancement work, newest first. Each row is a
one-line summary; click the ID for the full write-up (finding, analysis, resolution, evidence) in
[`improvements/`](improvements/). Originated from the 2026-07-25 Stripe docs testing session
(`docs.stripe.com`, via the playground) — grounded scores pinned at 100% while cold scored much
lower, and every generated question had an answer stated verbatim in the docs.

Status legend: `open` · `investigating` · `shipped` · `shipped (pending release)` · `descoped` ·
`wontfix` · `verified (already implemented)`

| ID | Description | Analysis | Resolution | Status | Shipped in |
|---|---|---|---|---|---|
| [I13](improvements/I13-questions-audit-is-unversioned.md) | `questions-audit.json` carries no version field, and its shape has already forked between builds | `report.json` has `schemaVersion`; the audit has no equivalent, so a consumer must sniff keys to tell the shapes apart and cannot infer the shape from the release version | `AUDIT_SCHEMA_VERSION` (starts at **2**, since the unversioned 0.1.5/0.1.6 shape is 1 by implication) stamped by `runEval` on success and on hard-fail; shipped together with the per-chunk derivation merge that caused the fork | shipped (pending release) | — |
| [I12](improvements/I12-llm-request-timeout-not-configurable.md) | No way to raise the 120 s LLM request timeout, and whole-batch derivation exceeds it on slow local hardware | The timeout is hardcoded in the client while the derivation request grows with chunk count × requested questions, so the configurations most likely to exceed it are exactly the small-model ones `--preset local-small` exists to serve | Batching half fixed 2026-08-03 (per-chunk derivation bounds each request to one question); the timeout itself is still hardcoded — `--request-timeout <ms>` proposed, not built | open | — |
| [I11](improvements/I11-verify-inflation-not-stripe-specific.md) | Is the 100%-grounded inflation Stripe-specific or systemic? | [I3]/[I4] should generalize, but unconfirmed against a second docs site | Needs a live multi-site run — not attempted | open | — |
| [I10](improvements/I10-benchmark-gemma-vs-other-models.md) | Benchmark gemma vs. other target models on Stripe docs | Pure "go run it" task; [I1] already unblocks it | Needs a live run with API keys — not attempted | open | — |
| [I9](improvements/I9-multi-model-comparison-mode.md) | No CLI mode to compare several target models in one run | Per-role model selection already exists ([I1]); this is a new CLI/UX feature, not a fix | `--target-compare` flag proposed, not built | descoped | — |
| [I8](improvements/I8-per-topic-category-mix-blocked.md) | "One question per chunk" blocks a category mix *within* one topic | [I3] diversifies across topics, never within one; relaxing the cap touches D9 budget + dedup logic | Prototype behind a flag, not built this pass | descoped | — |
| [I7](improvements/I7-multi-part-questions.md) | Multi-part questions (answer split across chunks) not supported | `grounding.ts`/`questions.ts` assume one question ↔ one chunk end-to-end; a shortcut here fails silently | Needs `sourcePassages[]` + multi-URL threading, not built | descoped | — |
| [I6](improvements/I6-judge-self-consistency-signal.md) | No signal measures judge *correctness*, only how it's invoked | N-sample self-consistency (temperature/seed already thread through) is buildable but multiplies judge cost | `--judge-samples N` proposed, not built | open | — |
| [I5](improvements/I5-judge-parameter-audit.md) | Judge parameters and their tradeoffs were undocumented | Every param tunes *how* the judge runs; none measure *whether it's right* | `JUDGE_PARAMETER_AUDIT.md` written | shipped | 0.1.5 |
| [I4](improvements/I4-judge-unanswerable-scoping-by-category.md) | Judge `unanswerable` verdict silently dropped hard questions from scoring | Non-`direct` categories are *by design* about points the excerpt may not confirm; old rule graded them all `unanswerable` → excluded → reproduces the 100% symptom | `judgePrompt`'s `unanswerableRule` is now category-scoped | shipped | 0.1.5 |
| [I3](improvements/I3-question-category-diversity.md) | All questions were answer-obvious; grounded accuracy pinned at 100% | Verbatim-answerable questions don't stress-test anything; needed harder question categories + a way to see the score decompose | `QuestionCategory` (direct/semantic-stress/ambiguous/edge-case) + `byCategory` breakdown, surfaced in CLI, HTML/markdown reports, and the playground's live UI | shipped | 0.1.5 |
| [I2](improvements/I2-no-visibility-into-model-approach.md) | No visibility into *how* a model approaches/reasons about a question | No rubric exists for "good approach"; pipeline only ever captures the final verdict | No design yet | open | — |
| [I1](improvements/I1-target-model-selection-already-available.md) | "User has no control over which target model answers questions" | False — `--target`/`--judge`/`--question-model` already exist | Verified, not rebuilt | verified (already implemented) | — |

## Conventions

- One detail file per entry in [`improvements/`](improvements/), named `I<n>-<slug>.md`.
- New entries get the next `I<n>` id and a new row at the **top** of the table.
- Keep the table cells to one line each; put findings, analysis, and evidence in the detail file.
- When work ships, set **Status** to `shipped` and **Shipped in** to the released version.
- `verified (already implemented)` is for items that turned out to already be solved by existing
  code — distinct from `shipped`, which means new work landed.
- `descoped` is for items with a clear proposed next step that wasn't attempted this pass (as
  opposed to `wontfix`, which means rejected outright — no `wontfix` entries yet).

## Related

See `JUDGE_PARAMETER_AUDIT.md` for the full judge parameter writeup referenced by [I5]/[I6].
