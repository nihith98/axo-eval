# Design: AXO Agent Answer Accuracy Eval — Thin Slice + AI Dev Harness

**Date:** 2026-07-06
**Status:** Approved for implementation (autonomous session; decisions documented with rationale below)
**Source of truth:** `Pre-Generation-Documents/AXO-Thin-Slice-Overview.md`

---

## 1. What we're building

Two deliverables in one session:

1. **AI development harness** — project-scoped Claude Code agents and skills covering frontend, backend, devops, and cloud hosting so that all future work on this repo is done through consistent, convention-carrying agents.
2. **Thin slice implementation** — the Agent Answer Accuracy Eval described in the overview doc: derive questions from a product's docs, ask models cold vs. grounded in the site's `llms.txt`, grade with an LLM judge, and produce a shareable report.

## 2. Scope decisions (with rationale)

| Decision | Choice | Why |
|---|---|---|
| Language/runtime | TypeScript, Node ≥ 20, npm workspaces monorepo | One language across CLI, playground, and action; `npx` is the distribution channel named in the overview; the eventual AXO platform is web-infra-shaped, so TS is the natural home. |
| Packages | `packages/core` (pipeline lib), `packages/cli` (bin), `apps/playground` (server + UI), root `action.yml` | Core is UI-agnostic and testable; CLI and playground are thin shells over it — mirrors the "three surfaces" in the overview. |
| Model providers | Anthropic (native fetch client) + any OpenAI-compatible endpoint (fetch) + deterministic mock | Multi-model is core to the pitch ("ChatGPT, Claude, Perplexity"). Fetch-based clients avoid SDK weight. Mock client makes the whole pipeline testable and demoable with zero API keys. |
| Default models | Question gen: `claude-haiku-4-5-20251001` (cheap). Judge: `claude-sonnet-5` (quality). Target: configurable, default `claude-sonnet-5`. | Matches "cheap models, no infra" constraint; judge quality matters most. |
| Docs ingestion | `llms.txt` discovery at domain root → linked pages; fallback to `sitemap.xml`; fallback to crawling same-origin links from the start URL. Page cap default 25. | Keeps runs cheap and bounded; llms.txt-first because grounding condition needs it anyway. |
| HTML → text | Small internal extractor (strip scripts/styles/nav, keep headings/paragraphs/code/tables) | Avoids heavyweight deps; fidelity is "good enough for question derivation + judge grounding". Can swap for a real converter later. |
| Grading scale | Judge scores each answer: `correct` / `partial` / `incorrect` + `hallucinated` flag + explanation + the source passage. Accuracy = (correct + 0.5·partial) / total. | Simple, explainable, produces the "list of specific errors with correct source passage" that is the shareable object. |
| Report outputs | `report.json` (canonical), `report.html` (shareable), `badge.svg` (embeddable), markdown summary (CI step summary) | Exactly the three-part report in the overview §3.4 plus the badge named in §3.5. |
| Playground | Single-page UI + small Hono server exposing `POST /api/run` (SSE progress) reusing core | Hono runs on Node today and Cloudflare Workers later — aligns with the cloud-hosting skill. No accounts, no persistence (overview §4). |
| GitHub Action | Composite action wrapping `npx axo-eval run` with `min-score` gate + step summary | Cheapest possible CI surface; no custom JS action runtime to maintain. |
| Out of scope | llms.txt generation, leaderboard batch run, accounts/billing, hosting deployment itself, citation-share claims | Per overview §4. Leaderboard is a *usage* of the CLI (documented in devops skill), not code. |

## 3. Architecture

```
packages/core
├── src/
│   ├── types.ts          # Report schema, config, question/answer/judgment types
│   ├── llm/
│   │   ├── client.ts     # LlmClient interface + factory
│   │   ├── anthropic.ts  # fetch-based Anthropic Messages API client
│   │   ├── openai.ts     # fetch-based OpenAI-compatible client
│   │   └── mock.ts       # deterministic mock for tests/demo
│   ├── ingest/
│   │   ├── fetcher.ts    # polite fetch w/ timeout + UA
│   │   ├── llmstxt.ts    # discover + parse llms.txt / llms-full.txt
│   │   ├── sitemap.ts    # sitemap.xml fallback
│   │   └── extract.ts    # HTML → readable text
│   ├── pipeline/
│   │   ├── questions.ts  # derive questions anchored to source passages
│   │   ├── runner.ts     # dual-condition (cold/grounded) answer runs
│   │   ├── judge.ts      # LLM-as-judge grading
│   │   └── score.ts      # aggregation, cold-vs-grounded diff
│   ├── report/
│   │   ├── html.ts       # shareable HTML report
│   │   ├── badge.ts      # SVG badge
│   │   └── markdown.ts   # CI step summary
│   └── index.ts          # runEval() orchestrator with progress callbacks
packages/cli               # commander bin: run / report subcommands
apps/playground            # Hono server + static single-page UI
action.yml                 # composite GitHub Action
.claude/agents + skills    # the AI dev harness
```

**Data flow:** `runEval(config)` → ingest (llms.txt + pages) → derive N questions (each with `sourcePassage` + `sourceUrl`) → for each question × condition {cold, grounded} ask target model → judge each answer against its source passage → aggregate → `EvalReport` → renderers.

**Error handling:** every LLM call and page fetch is individually try/caught; failures degrade (a failed question is dropped and counted in `report.warnings`, a failed condition marks that answer `error`). A run only hard-fails if ingestion yields zero usable content or all question derivation fails. Judge JSON is parsed with a tolerant extractor (fenced-block stripping + first-brace scan) and one retry.

**Grounding condition:** grounded runs prepend `llms-full.txt` if present, else `llms.txt`, else (flagged in report) the concatenated extracted pages — so sites *without* llms.txt still get a report whose headline is "here's what grounding would do for you".

## 4. AI dev harness design

Project-scoped, committed to the repo so any Claude Code session picks them up.

**Agents** (`.claude/agents/*.md`): `axo-backend` (core pipeline), `axo-frontend` (playground + HTML report UI), `axo-devops` (CI/packaging/action/release), `axo-cloud` (hosting/deploy). Each declares its domain, the skills it must load, conventions, and definition-of-done.

**Skills** (`.claude/skills/*/SKILL.md`):
- `axo-eval-pipeline` — pipeline architecture, prompt templates, provider abstraction rules, cost guardrails
- `axo-report-format` — report JSON schema contract, HTML/badge/markdown conventions
- `axo-playground-ui` — UI conventions, SSE protocol, design language
- `axo-devops-ci` — monorepo layout, test/build commands, npx packaging, action versioning, release checklist, leaderboard batch runbook
- `axo-cloud-hosting` — deployment targets (Cloudflare Pages/Workers primary, Fly.io fallback), env vars/secrets, cost ceilings

Plus root `CLAUDE.md` wiring it together (commands, structure, which agent/skill for what).

## 5. Testing

Vitest at the workspace root. Unit: llms.txt parsing, HTML extraction, scoring math, badge/markdown/HTML rendering, judge-JSON tolerant parsing. Integration: full `runEval` against the mock client + fixture site content — asserts a complete report with cold < grounded accuracy (mock is seeded to behave that way). No live-API tests in CI; a `--mock` flag on the CLI doubles as the demo mode.

## 6. Success criteria for this session

1. `npm test` green.
2. `npx axo-eval run --mock <fixture>` produces JSON + HTML + badge end-to-end.
3. Playground boots and completes a mock run in the browser.
4. Harness agents/skills present, valid frontmatter, referenced from CLAUDE.md.
