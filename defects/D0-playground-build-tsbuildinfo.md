# D0 — Playground build breaks when `dist/` is deleted but tsbuildinfo remains

- **Status:** worked around (runtime), hardening pending
- **Severity:** low
- **Area:** `apps/playground` — `package.json` build script
- **Reported:** 2026-07-22
- **Fixed in:** —

## Symptom
```
Error: Cannot find module '…/apps/playground/dist/server.js'
```
from `npm run dev` even though the build script ran.

## Suspected cause
`tsc -b` is incremental: it reads `apps/playground/tsconfig.tsbuildinfo`, sees the inputs
unchanged, and emits nothing. If `dist/` was removed (clean, manual delete) while the
buildinfo stayed, the build is a silent no-op and there's no `dist/server.js` to run. Same
latent trap exists for `packages/cli` if its `dist` is ever deleted.

## Proposed fix
Make the playground (and cli) build self-healing — e.g. `"build": "tsc -b --force"`, or a
prebuild that clears stale state. Costs a fraction of a second at this project size.

## Workaround (already applied at runtime)
`npx tsc -b --force` regenerated `dist/` and `npm run dev` works again.
