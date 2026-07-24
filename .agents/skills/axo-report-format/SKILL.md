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
  scores: {
    cold: ConditionScore;           // { accuracy: 0..1, correct, partial, incorrect, hallucinations, graded }
    grounded: ConditionScore;
    delta: number;                  // grounded.accuracy - cold.accuracy
  };
  questions: QuestionResult[];      // question, sourceUrl, sourcePassage, answers: { cold, grounded }
  warnings: string[];
  config: { maxQuestions: number; maxPages: number; questionModel: string; judgeModel: string };
}
// each answer: { text, verdict: 'correct'|'partial'|'incorrect', hallucinated, explanation, error? }
```

Rules: schema changes bump `schemaVersion` and keep renderers backward-compatible for one version. Accuracy is always stored 0..1; render as `%` with no decimals ≥10%, one decimal below.

## Renderers

| Output | Module | Conventions |
|---|---|---|
| HTML | `report/html.ts` | Single self-contained file, inline CSS, readable without JS. Order: headline scores (cold vs grounded + delta) → error list (each wrong answer with correct source passage + link) → full Q&A appendix. |
| Badge | `report/badge.ts` | Flat SVG, shields.io-like: label "agent answer accuracy", value = grounded % (fallback cold). Color: ≥80 green `#3fb950`, ≥60 yellow `#d29922`, else red `#f85149`. |
| Markdown | `report/markdown.ts` | GitHub step-summary friendly: score table, delta line, top-5 errors. No HTML tags beyond `<details>`. |

## Common mistakes

- Recomputing scores in a renderer — always read `report.scores`, never re-derive from `questions`.
- Making the HTML report depend on network assets (fonts/CDN) — it must open from a file:// URL offline.
- Showing delta without sign — `+23%` is the money number; always signed.
