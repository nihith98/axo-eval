---
name: axo-devops-ci
description: Use when touching CI workflows, npm packaging/publishing, the GitHub Action (action.yml), release steps, or running the leaderboard batch for the AXO eval repo.
---

# AXO DevOps & CI

## Overview

Distribution *is* the product strategy: `npx axo-eval` must work cold, the GitHub Action must be copy-pasteable, and CI must run without API keys (mock mode only).

## Monorepo commands

| Task | Command |
|---|---|
| Install | `npm install` (root; npm workspaces) |
| All tests | `npm test` (vitest, root) |
| Typecheck/build | `npm run build` (tsc -b) |
| CLI locally | `node packages/cli/bin/axo-eval.js run <url> --mock` |
| Playground dev | `npm run dev -w apps/playground` |
| Pack check | `npm pack -w packages/cli` then install tarball in temp dir |

## Packaging rules

- Only `axo-eval` (the CLI) is actually published to npm. `@axo/core` is **not published** (`npm view @axo/core` 404s) and is not an npm dependency of the CLI — `packages/cli`'s build step (`tsc -b && esbuild src/cli.ts --bundle ...`) bundles core straight from its TS source via the workspace project reference, so there's nothing to publish separately. Don't add `@axo/core` as a runtime dependency in `packages/cli/package.json`; that would require actually publishing it first.
- `files` allowlist in each package.json; never ship tests/fixtures.
- Node engine `>=20`. No postinstall scripts (npx trust).

## GitHub Action

- `action.yml` at repo root, **composite** action: setup-node → `npx axo-eval@<pinned> run ...` → write markdown summary to `$GITHUB_STEP_SUMMARY` → fail if score < `min-score` input.
- Version by git tags `v1`, `v1.x.y`; move the `v1` major tag on compatible releases.
- Inputs: `url` (required), `min-score` (default 0), `mock` (default false), `model`/`judge-model`/`base-url`/`api-key` (wired to `LLM_*` env vars, never logged — any OpenAI-compatible endpoint).

## CI policy

- `.github/workflows/ci.yml`: install → build → test on Node 20, ubuntu-latest. Mock mode only — **no live LLM calls, no secrets in CI**.
- Live smoke test = manual runbook step before release: run CLI against 2 known sites with real keys, eyeball the HTML report.

## Release checklist

1. `npm test` + `npm run build` green
2. `npm pack` CLI, install in temp dir, `axo-eval run --mock` works
3. Bump versions in all three workspace `package.json`s (core, cli, playground — kept in lockstep even though only cli publishes), publish `axo-eval` (the only publishable package)
4. Tag `vX.Y.Z`, move `v1` tag, GitHub release with changelog
5. Verify `npx axo-eval@latest run https://hono.dev --mock` from a clean machine/dir (there is no `--version` flag — only `-h`/`--help`)

## Leaderboard batch runbook

`scripts/leaderboard.md` documents it; essence: loop `axo-eval run <url> --json out/<slug>.json` over the 30-50 target sites with real keys, then aggregate JSONs into a ranked table (grounded accuracy desc). Budget ≈ maxQuestions × 2 conditions × sites LLM calls — estimate cost before running.
