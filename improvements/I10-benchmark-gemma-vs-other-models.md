# I10 — Benchmark gemma vs. other target models on Stripe docs

- **Status:** open — needs a live run
- **Priority:** low
- **Area:** none — validation task, not a code change
- **Reported:** 2026-07-25 — Stripe docs testing session (`IMPROVEMENTS.md` follow-up notes)
- **Shipped in:** —

## Finding
"Benchmark gemma4 performance vs other models on Stripe docs." Original observation: "gemma4
achieves extreme accuracy with grounded documentation; need to benchmark other models."

## Analysis
Purely a "go run it" task — target-model selection is already available ([I1]), so nothing in the
pipeline blocks this. It requires live API keys / a running Ollama instance and real LLM spend,
neither available in an unattended session.

## Proposed next step
`axo-eval run https://docs.stripe.com --target gemma:4b` vs. `--target gpt-4.1` (or similar),
comparing grounded accuracy **and** [I3]'s per-category breakdown across models — the category
breakdown is likely to be more diagnostic here than the flat score, since a model that's "extremely
accurate" only on `'direct'` questions and mediocre on `'edge-case'` ones tells a different story
than uniform accuracy across categories.

## Related
- [I1] — the capability this depends on (already shipped).
- [I3] — makes this benchmark more informative once run.
- [I11] — the companion validation task (is the underlying symptom Stripe-specific).
