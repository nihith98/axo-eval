# D7 — Ship the D3 / D4 / D5 fixes as npm release 0.1.3

- **Type:** release task (not a code defect)
- **Status:** fixed
- **Severity:** medium (the fixes are complete but not yet available to users via `npx`)
- **Area:** `packages/core`, `packages/cli` — versioning, publish, tags
- **Reported:** 2026-07-22
- **Fixed in:** 0.1.3

## Context
The following are built, tested (now **87 tests green**), and sitting **uncommitted on `main`**,
but the published npm version is still **0.1.2**:
- [D3](D3-opaque-no-questions.md) — diagnostic for off-schema question JSON.
- [D4](D4-llm-output-not-auditable.md) — `questions-audit.json` audit trail.
- [D5](D5-judge-non-json.md) — judge JSON-only retry, hardened prompts, 1024-token judge cap,
  `jsonMode` client capability, "0 graded" top-level warning.
- [D6](D6-grounding-uses-index-not-content.md) — per-question grounding from page content
  (`planGrounding`), new `EvalReport.groundingMode`. **Added to the 0.1.3 scope** (the D3–D6
  changes are intermingled in one working tree; shipping them together avoids git surgery).

## Plan
1. `npm test` + `npm run build` green — **done: 87 tests pass, build clean.**
2. `npm pack` the CLI, install in a temp dir, confirm `axo-eval run --mock` works — **done:**
   clean-install of `axo-eval-0.1.3.tgz` ran end-to-end against a local fixture; summary showed
   `grounding llms.txt (full-context)` and `report.json` carried `groundingMode`.
3. Bump versions **core first**, then CLI/playground — **done in the working tree** (core, cli,
   playground → 0.1.3; playground `@axo/core` dep → 0.1.3; `package-lock.json` synced). Not committed.
4. **[maintainer — 2FA]** Commit the release on a branch, publish `@axo/core` → publish `axo-eval`
   (each publish needs an authenticator OTP only the maintainer can produce).
5. **[maintainer]** Tag `v0.1.3`, move the `v1` major tag, cut a GitHub release with the changelog.
6. **[maintainer]** Verify `npx axo-eval@latest --version` from a clean dir.

Steps 1–3 are complete (reversible prep, no commit/push). Steps 4–6 are the maintainer's — they
require npm 2FA and are outward-facing/irreversible. Exact commands are in the session hand-off.

## Resolution — shipped 2026-07-24

`axo-eval@0.1.3` published to npm on 2026-07-24, tag `v0.1.3` pushed, GitHub release cut.
Verified 2026-08-03 via `npm view axo-eval` and `gh release list`.

Two steps in the Plan above were written before the facts were settled and did **not** happen
as described — left in place as the record, corrected here:

- **Step 4 — `@axo/core` was not published.** It is `private: true` and is bundled into the CLI
  from workspace TS source by esbuild, so there is nothing to publish separately
  (re-confirmed for 0.1.6 in `00bc24e`). Only `axo-eval` is published.
- **Step 6 — there is no `--version` flag.** The clean-dir check is
  `npx axo-eval@latest run <url> --mock`; `-h`/`--help` is the only informational flag.

## Notes
- Follows the release checklist in the `axo-devops-ci` skill / `scripts/leaderboard.md` conventions.
- Branch off `main` first (do not commit release bumps directly to `main`).
- 2FA: every publish requires an authenticator OTP only the maintainer can produce.
