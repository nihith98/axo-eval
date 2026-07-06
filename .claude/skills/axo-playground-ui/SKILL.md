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
├── src/server.ts     # Hono app: GET / (static), POST /api/run (SSE), GET /healthz
└── public/index.html # single page, hand-written HTML/CSS/JS
```

- `POST /api/run` body: `{ url, mock?: boolean }`. Responds as SSE: `progress` events (`{ stage, message, current?, total? }` — forwarded from core's `onProgress`), then one `report` event with the full `EvalReport`, or an `error` event. Always ends the stream.
- Server holds no state between requests. Report lives only in the browser tab.
- Keep the server Workers-portable: no `fs`, no `__dirname` tricks in request handlers; static HTML is imported/inlined at build time or served via the node adapter only in `server.ts`'s entry section.

## Design language

- Dark technical theme: near-black background `#0d1117`, panel `#161b22`, text `#e6edf3`, accent teal `#2dd4bf`; system font stack + `ui-monospace` for numbers/code.
- Headline = two big score tiles (Cold / Grounded) + signed delta chip between them. Errors list below, each card: question → model's wrong claim → "what the docs actually say" passage + source link.
- Progress states matter (runs take ~1-3 min live): show stage checklist (fetch → questions → answers → judging → scoring) driven by SSE `stage`.
- Badge embed snippet + "download report.html" button after completion.

## Guardrails

- `mock: true` must work with zero API keys — demo path and E2E test path.
- Per-IP rate limit and `MAX_CONCURRENT_RUNS` env cap stay in place (free-tier abuse is the #1 operational risk).
- No client-side reshaping of the report; render `EvalReport` fields as-is (see axo-report-format skill).

## Common mistakes

- Buffering the whole SSE response (must flush per event; disable proxy buffering headers).
- Fetch-on-submit without disabling the form → duplicate concurrent runs from double-clicks.
