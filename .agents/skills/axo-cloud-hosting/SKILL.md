---
name: axo-cloud-hosting
description: Use when deploying, hosting, or operating the AXO eval playground — Cloudflare/Fly.io deploys, DNS, secrets, rate limiting, cost caps, health checks, or rollback.
---

# AXO Cloud Hosting

## Overview

Only the playground gets hosted (CLI/action run on user machines). Thin-slice constraints: no accounts, no database, no data retention, and a hard monthly cost ceiling — a free tool must not be able to bankrupt the project.

## Targets

**Not yet implemented**: as of this writing there is no `wrangler.toml`, `fly.toml`, Dockerfile, or `wrangler`/Cloudflare dependency anywhere in the repo — the playground currently only runs via `npm run dev -w apps/playground` (Node, `@hono/node-server`). The table below is the intended deploy path for whoever does this work, not a description of existing infra.

| Target | When | Deploy |
|---|---|---|
| Cloudflare Workers (primary) | Default — Hono is Workers-native; aligns with platform's later edge-hosting epic | `wrangler deploy` from `apps/playground` (add `wrangler.toml` — doesn't exist yet) |
| Fly.io (fallback) | Only if a Node-only dependency blocks Workers | `fly deploy` (add `fly.toml` + Dockerfile — doesn't exist yet) |

## Environment & secrets

| Var | Purpose | Status |
|---|---|---|
| `LLM_BASE_URL` | OpenAI-compatible endpoint serving all models (provider-neutral) | implemented (`llm/client.ts`) |
| `LLM_API_KEY` | key for that endpoint (`OPENAI_API_KEY` accepted as fallback) | implemented |
| `LLM_MODEL` | default model for all roles; `LLM_TARGET_MODEL`/`LLM_JUDGE_MODEL`/`LLM_QUESTION_MODEL` override per role | implemented |
| `MAX_CONCURRENT_RUNS` | server-wide cap (default 2), `<= 0` disables it | implemented (`apps/playground/src/server.ts`) |
| `RATE_LIMIT_PER_HOUR` | per-IP run cap (default 3), `<= 0` disables it | implemented (`apps/playground/src/server.ts`) |
| `RUN_BUDGET_USD` | soft per-run LLM spend cap; abort run when estimate exceeds | **not implemented** — no code reads this var; treat as a design intent for whoever hosts this, not an existing guardrail |

Secrets only via platform store: `wrangler secret put NAME` / `fly secrets set NAME=...`. Never in wrangler.toml `[vars]`, never in git.

## Operational rules

- Every deploy: run `curl https://<host>/healthz` after; document the rollback (`wrangler rollback` / `fly releases` + `fly deploy --image <prev>`).
- Abuse controls are non-negotiable: the implemented per-IP rate limit + concurrency cap must survive every refactor; a per-run spend cap (`RUN_BUDGET_USD`) is not implemented yet and should be added before a real deploy — the playground calls paid LLM APIs on anonymous traffic.
- Logs must never contain API keys or full grounding docs (PII-ish + huge). Log run id, url host, durations, token counts.
- DNS: playground lives on a subdomain (e.g. `eval.<domain>`), CNAME to the platform; strict TLS.

## Cost model

Per run ≈ maxQuestions × (2 target calls + 2 judge calls) + 1 question-gen call. With defaults (12 q, haiku/sonnet) ≈ $0.05–0.15/run. `RATE_LIMIT_PER_HOUR` × expected traffic bounds worst-case daily spend — recompute before raising limits.

## Common mistakes

- Deploying with dev CORS (`*`) left on `POST /api/run` — lock to the playground origin.
- Workers 30s CPU limits vs multi-minute runs: keep runs streaming via SSE (I/O-bound waits are fine); if CPU-bound work grows, move to Queues/Durable Objects before raising limits.
