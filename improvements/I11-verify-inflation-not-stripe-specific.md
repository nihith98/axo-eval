# I11 — Verify the 100% grounding inflation isn't Stripe-specific

- **Status:** open — needs live multi-site runs
- **Priority:** low
- **Area:** none — validation task, not a code change
- **Reported:** 2026-07-25 — Stripe docs testing session (`IMPROVEMENTS.md` follow-up notes)
- **Shipped in:** —

## Finding
"Check if 100% grounding score is specific to Stripe or systemic across other docs."

## Analysis
[I3]/[I4] should reduce the 100%-pin symptom in general — it's driven by question obviousness and
judge scoping, neither of which are Stripe-specific mechanisms — but this repo has no evidence yet
from a second docs site. Stripe's docs are unusually dense and well-structured (curated
`llms-full.txt`), which may itself have contributed to how easy the original all-`'direct'`
questions were; a sparser or less curated site could behave differently in either direction.

## Proposed next step
Run `axo-eval run <url>` (non-mock) against 2–3 other docs sites with different content
characteristics (e.g. one with a curated `llms-full.txt` like Stripe, one relying on
`extracted-pages` fallback, one with a terse `llms.txt` index) and compare grounded accuracy and
[I3]'s category breakdown before/after this change.

## Related
- [I3] — the fix whose generality this would confirm.
- [I10] — the companion validation task (per-model benchmarking) that should run alongside this.
