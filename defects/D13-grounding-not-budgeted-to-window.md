# D13 — Grounded answers come back empty because grounding isn't budgeted to the context window

- **Status:** fixed (pending release)
- **Severity:** medium (grounded condition silently loses answers on the untuned default config)
- **Area:** `packages/core` — `pipeline/grounding.ts`, `pipeline/budget.ts`
- **Reported:** 2026-07-24 — found by the 0.1.4 re-run matrix (`E:\Fable5\eval_reports\0.1.4\run-01-default`)
- **Fixed in:** 0.1.4 (pending)

## Symptom
With `--ctx 4096` but the default `maxGroundingChars` (60000), grounded answers return empty and are
dropped by the degenerate-answer guard (D10). run-01 lost 2 of 4 grounded answers this way.

## Root cause
`planGrounding` windowed each grounded prompt to `maxGroundingChars` — up to 60000 chars ≈ 15000
tokens, ~4× a 4096-token window. The grounded system prompt therefore overflowed the window; the
model saw a truncated prompt and returned nothing. D9 budgeted the *derivation* prompt and every
call's `max_tokens`, but the grounding doc size itself was never tied to the window.

## Fix (0.1.4)
New `budget.ts` `groundingBudgetChars(maxGroundingChars, contextTokens)` caps grounding at half the
window in chars (`contextTokens * 0.5 * 4`) when a window is known, else returns the configured cap
unchanged. `planGrounding` takes `contextTokens`, windows to that effective budget, and notes the cap
in its warning. `index.ts` passes `config.contextTokens`. Covered by `test/grounding.test.ts` (cap +
no-window regression).

## Related
- [D9] — this is the grounding-side companion to D9's derivation/completion budgeting.
- [D10] — the degenerate-answer guard is what surfaced the empty grounded answers instead of scoring them.
