---
name: axo-playground-ui
description: Use when working on apps/playground — the web playground UI, its Hono server, the run API, or SSE progress streaming in the AXO eval repo.
---

# AXO Playground UI

## Overview

The playground is the free, no-install surface: paste a docs URL → watch the eval run → get the shareable report. One static page + one API, reusing `@axo/core`. No accounts, no persistence, no framework, no build step.

## Architecture

```
apps/playground/
├── src/server.ts  # Hono app: GET / (page), POST /api/run (SSE), POST /api/render-html, GET /healthz
└── src/page.ts    # exports PAGE_HTML — single page, hand-written HTML/CSS/JS, inlined (no public/ dir)
```

- `POST /api/run` body: `{ url, mock?: boolean, config?: {...} }`. `config` carries the same tunable knobs as the CLI (`targetModel`, `questionModel`, `judgeModel`, `maxQuestions`, `maxPages`, `maxGroundingChars`, `chunkSize`, `maxChunks`, `maxChunksPerPage`, `minQuoteChars`) — the page's "advanced" `<details>` section exposes these as inputs (`#cfgTarget`, `#cfgQuestionModel`, `#cfgJudge`, `#cfgQuestions`, `#cfgPages`, `#cfgGrounding`, `#cfgChunkSize`, `#cfgMaxChunks`, `#cfgPerPage`, `#cfgMinQuote`); the server clamps every numeric value server-side (`num()` in `server.ts`) regardless of what the client sends. Temperatures and `seed` are deliberately not exposed in the UI — CLI only. Responds as SSE: `progress` events (`{ stage, message, current?, total? }` — forwarded from core's `onProgress`), then one `report` event with the full `EvalReport`, or an `error` event. Always ends the stream.
- `POST /api/render-html` body: a full `EvalReport` (validated by `schemaVersion === 1`); returns the same `renderHtml()` output as the CLI, for a "view as report.html" action without a re-run.
- Server holds no state between requests. Report lives only in the browser tab.
- Keep the server Workers-portable: no `fs`, no `__dirname` tricks in request handlers; `PAGE_HTML` is a plain string import, no build-time asset pipeline; the node adapter (`serve(...)`) is gated behind the `isMain` check so a Workers entry can import `app` directly.

## Design language

- Dark technical theme (see `:root` custom properties in `page.ts`): background `#0a0e14`, panel `#10151d`/`#151b25`, line `#232b38`, text `#dfe7f1`, muted `#77839a`, accent teal `#2dd4bf` (dim `#155e56`); system font stack + a `--mono` stack for numbers/code/labels.
- Headline = two big score tiles (Cold / Grounded) + signed delta chip between them. Errors list below, each card: question → model's wrong claim → "what the docs actually say" passage + source link.
- Progress states matter (runs take ~1-3 min live): show stage checklist (fetch → questions → answers → judging → scoring) driven by SSE `stage`.
- Badge embed snippet + "download report.html" button after completion.

## Guardrails

- `mock: true` must work with zero API keys — demo path and E2E test path.
- Per-IP rate limit (`RATE_LIMIT_PER_HOUR`) and `MAX_CONCURRENT_RUNS` env caps stay in place (free-tier abuse is the #1 operational risk); either can be set `<= 0` to disable for local/self-hosted runs.
- No client-side reshaping of the report; render `EvalReport` fields as-is (see axo-report-format skill).

## Common mistakes

- Buffering the whole SSE response (must flush per event; disable proxy buffering headers).
- Fetch-on-submit without disabling the form → duplicate concurrent runs from double-clicks.
