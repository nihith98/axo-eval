# AXO — Agent Answer Accuracy Eval (thin slice)

Measures how accurately AI models answer real questions about a product's docs — cold vs. grounded in the site's `llms.txt` — and shows maintainers exactly what models get wrong. This repo is the demand-validation thin slice for the AXO platform. The scope-boundary and design docs (`AXO-Thin-Slice-Overview.md` §4 out-of-scope is binding; the thin-slice design spec) are kept off `main` to keep the public file list focused — find them on the `archive/pre-generation-docs` branch under `Pre-Generation-Documents/` and `docs/superpowers/specs/`.

## Structure

- `packages/core` — eval pipeline library (`@axo/core`): ingest → questions → cold/grounded runs → judge → score → `EvalReport`
- `packages/cli` — `axo-eval` npx CLI (the only published package), emits report.json / report.html / badge.svg / summary.md / questions-audit.json
- `apps/playground` — Hono server + single-page UI (paste URL → report)
- `action.yml` — composite GitHub Action wrapping the CLI

## Commands

- `npm install` · `npm test` (vitest) · `npm run build` (tsc -b)
- CLI: `node packages/cli/bin/axo-eval.js run <url> --mock`
- Playground: `npm run dev -w apps/playground`

## AI harness — who does what

| Work | Agent | Must-load skills |
|---|---|---|
| Core pipeline, prompts, providers | `axo-backend` | `axo-eval-pipeline`, `axo-report-format` |
| Playground UI, HTML report, badge | `axo-frontend` | `axo-playground-ui`, `axo-report-format` |
| CI, packaging, action, releases | `axo-devops` | `axo-devops-ci` |
| Hosting, deploys, secrets, cost | `axo-cloud` | `axo-cloud-hosting` |

Load the mapped skill(s) before editing that area even when working outside the agents.

## Hard rules

- `EvalReport` is a versioned public contract — renderers adapt to it, never reshape it.
- All LLM calls go through the `LlmClient` interface and speak the **OpenAI-compatible open standard** (endpoint via `LLM_BASE_URL`/`LLM_API_KEY`, models via `LLM_MODEL` env) — never add a provider SDK dependency. Mock mode (`--mock`) must always work with zero API keys.
- CI never calls live LLM APIs.
- No accounts, no persistence, no data retention in the playground (thin-slice constraint).
