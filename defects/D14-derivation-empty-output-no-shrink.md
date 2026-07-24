# D14 — Derivation still fails deterministically in the mid-size-prompt danger zone (empty output not recovered by shrinking)

- **Status:** fixed (pending release)
- **Severity:** high (with D11 determinism, a danger-zone prompt now fails every time instead of sometimes)
- **Area:** `packages/core` — `pipeline/questions.ts`, `pipeline/budget.ts`
- **Reported:** 2026-07-24 — found by the 0.1.4 re-run matrix (`E:\Fable5\eval_reports\0.1.4\run-02`, `run-03`)
- **Fixed in:** 0.1.4 (pending)

## Symptom
Configs whose derivation prompt lands in the ~2.5k-token range (run-02: 10213 chars, 8 chunks;
run-03) return **empty** output from gemma on both attempts and hard-fail — even under the 4096-token
window. run-01 (trimmed to 4 chunks) succeeded; run-02 (8 chunks) failed. Fewer chunks = success.

## Root cause
Two compounding gaps left after D9:
1. **Retry didn't shrink.** On empty/unparseable output the retry resent the *same* prompt plus the
   `JSON_ONLY_RETRY` suffix (a *longer* prompt) — the exact behavior D9's analysis flagged (F12) but
   the fix only trimmed once up front; it never shrank *between attempts*.
2. **Determinism exposed it.** D11 set derivation to temperature 0 + seed, so a prompt size that
   used to fail only sometimes (temp 1.0) now fails every time. Good for reproducibility, but it
   turns a flaky config into a hard failure with no recovery.
3. The upfront trim fraction (0.7 of the window) was too generous — run-02 at 62% still returned empty.

## Fix (0.1.4)
`deriveQuestions` now distinguishes the two failure modes: **empty output** → halve the chunk set and
retry (a small model that returns nothing for a big prompt succeeds on a smaller one), warning each
time; **non-empty but unparseable** → one `JSON_ONLY_RETRY` corrective, as before. `PROMPT_SAFE_FRACTION`
lowered 0.7 → 0.55 so the upfront trim leaves more headroom. Covered by `test/questions.test.ts`
(shrink-on-empty), with the existing prose-corrective and salvage tests still green.

## Related
- [D8] (salvage), [D9] (upfront trim + completion budget), [D11] (determinism that exposed this).
