---
name: axo-report-format
description: Use when reading, producing, or rendering AXO eval reports — report.json schema changes, HTML report, SVG badge, markdown/CI summary, or anything consuming EvalReport.
---

# AXO Report Format

## Overview

`EvalReport` (defined in `packages/core/src/types.ts`) is a **versioned public contract** — the CLI writes it, the playground/HTML/badge/action all consume it, and users will script against it. Renderers adapt to the schema, never the reverse.

## Schema (v1)

```ts
interface EvalReport {
  schemaVersion: 1;
  site: { url: string; title?: string };
  generatedAt: string;              // ISO 8601
  target: { model: string };        // model under test
  groundingSource: 'llms-full.txt' | 'llms.txt' | 'extracted-pages' | 'none';
  groundingMode: 'full-context' | 'navigated-retrieval' | 'none';  // additive: how grounding was assembled (D6)
  scores: {
    cold: ConditionScore;           // { accuracy: 0..1, correct, partial, incorrect, hallucinations, graded, unanswerable?, byCategory? }
    grounded: ConditionScore;
    delta: number;                  // grounded.accuracy - cold.accuracy
  };
  questions: QuestionResult[];      // question, sourceUrl, sourcePassage, category?, answers: { cold, grounded }
  warnings: string[];
  config: { maxQuestions: number; maxPages: number; questionModel: string; judgeModel: string };
}
// each answer: { text, verdict: 'correct'|'partial'|'incorrect', hallucinated, explanation, error?, unanswerable? }
// category (additive, defaults to 'direct'): 'direct' | 'semantic-stress' | 'ambiguous' | 'edge-case'
// ConditionScore.byCategory: same shape as ConditionScore, keyed by category — lets a report show
// "direct: 100%, edge-case: 40%" instead of one flat number.
```

Rules: schema changes bump `schemaVersion` and keep renderers backward-compatible for one version. `groundingMode`, `category`, and `byCategory` were added additively after v1 shipped — old reports and renderers that ignore them still work; treat any absent field as "not present", not an error. Accuracy is always stored 0..1; render as `%` with no decimals ≥10%, one decimal below.

## `questions-audit.json` (`EvalAudit`) — versioned separately

Not part of `EvalReport`, but it is a second artifact the CLI writes on every run
(including hard-fails) and consumers script against it too. It carries its own
`auditSchemaVersion`, stamped by `runEval` before anything can throw:

- **absent** — the whole-batch record released as 0.1.5/0.1.6: `derivationPrompt`,
  `derivationRawOutputs[]`, `parsedItemCount`. Version 1 by implication; those files exist
  and can never gain the field.
- **2** — per-chunk derivation: `derivationCalls[]`, one entry per call (prompt, verbatim
  `rawOutput`, `finishReason`, `outcome`).

Bump `AUDIT_SCHEMA_VERSION` in `types.ts` whenever the derivation record changes shape. The
numbering starts at 2 so no version identifies both shapes — `derivationCalls.length` counts
calls and `derivationRawOutputs.length` counts batch attempts, different quantities that a
consumer reading one as the other turns into a wrong number that looks right (I13).

## Renderers

| Output | Module | Conventions |
|---|---|---|
| HTML | `report/html.ts` | Single self-contained file, inline CSS, readable without JS. Order: headline scores (cold vs grounded + delta) → per-category accuracy table (reads `scores.*.byCategory` directly, never recomputed) → error list (each wrong answer with correct source passage + link, category tagged) → full Q&A appendix. |
| Badge | `report/badge.ts` | Flat SVG, shields.io-like: label "agent answer accuracy", value = grounded % (fallback cold). Color: ≥80 green `#3fb950`, ≥60 yellow `#d29922`, else red `#f85149`. |
| Markdown | `report/markdown.ts` | GitHub step-summary friendly: score table, delta line, per-category breakdown, top-5 errors. No HTML tags beyond `<details>`. |

## Common mistakes

- Recomputing scores in a renderer — always read `report.scores` (including `byCategory`), never re-derive from `questions`.
- Making the HTML report depend on network assets (fonts/CDN) — it must open from a file:// URL offline.
- Showing delta without sign — `+23%` is the money number; always signed.
- Treating a missing `category`/`byCategory`/`groundingMode` as malformed — they're additive-since-v1 and legitimately absent on older reports or when a caller invokes `scoreCondition`/`scoreAll` directly without categories.
