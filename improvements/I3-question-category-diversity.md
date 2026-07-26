# I3 — Question category diversity (semantic-stress / ambiguous / edge-case)

- **Status:** shipped (pending release)
- **Priority:** critical — the actual fix for "grounded accuracy pins at 100%"
- **Area:** `packages/core` (`types.ts`, `pipeline/prompts.ts`, `pipeline/questions.ts`,
  `pipeline/score.ts`, `llm/mock.ts`, `report/html.ts`, `report/markdown.ts`),
  `apps/playground/src/page.ts`
- **Reported:** 2026-07-25 — Stripe docs testing session (`IMPROVEMENTS.md` §2)
- **Shipped in:** 0.1.5 (pending)

## Fix (0.1.5)
Added `QuestionCategory` (`'direct' | 'semantic-stress' | 'ambiguous' | 'edge-case'`; multi-part
descoped, see [I7]) as an additive optional field on `DerivedQuestion` / `QuestionResult`.
`questionPrompt` now asks the derivation model for a category-tagged mix with a one-line definition
per category, ending on the schema as usual (small-model JSON discipline, see D8/D14).
`questions.ts` parses and validates the tag, defaulting to `'direct'` when missing or unrecognized
— and now warns when *every* surviving question defaulted, so a model that ignores the field reads
as "the model didn't tag categories," not as a silent no-op (see Evidence).

`score.ts`'s `scoreCondition`/`scoreAll` compute an additive `ConditionScore.byCategory` breakdown
(same shape as the flat totals, keyed by category) so "direct: 100%, edge-case: 40%" is visible
instead of one flat number. `MockClient` (the `--mock` demo path, a hard rule per `CLAUDE.md`)
cycles categories across derived questions and varies its judge-verdict distribution per category,
so the mock run demonstrates the decomposition instead of looking unchanged.

Category tag + `byCategory` breakdown table render in `report.html`, `summary.md`, **and** the
playground's live inline UI (`page.ts`'s `showReport()`), which builds its score tiles and question
list directly from `report.scores` and bypasses `renderHtml` entirely — that only runs when the
user clicks "Download report.html". Fixing only the CLI/HTML renderers would have left this
invisible on the exact surface (the playground) the original testing session used to find the bug.

Covered by `test/questions.test.ts`, `test/score.test.ts`, `test/judge.test.ts`,
`test/run-eval.test.ts` (end-to-end: a non-`direct` category survives derivation → scoring →
rendering, and a backward-compatibility check that older/uncategorized reports render without the
new table).

## Finding
"All generated questions have obvious, directly-stated answers in the documentation... Missing
question categories: Semantic stress-test questions [to] trigger hallucination or model confusion,
Ambiguous questions, Multi-part questions, Edge case questions... the answer evaluation strategy
doesn't account for question category."

## Analysis
With every question phrased so its answer sits verbatim in the excerpt, a grounded model that
merely echoes the excerpt scores correct nearly every time — the 100% isn't wrong given the input,
it's just not measuring anything interesting. Diversifying question *difficulty*, not just
rephrasing the same fact, is what makes the grounded score informative.

## Evidence
- Manual `axo-eval run https://docs.stripe.com --mock --questions 12`: grounded accuracy went from
  a flat 100% to **75%**, with a visible per-category spread — direct 83%, semantic-stress 83%,
  ambiguous 67%, edge-case 67% (`report.json`'s `scores.grounded.byCategory`).
- Same categories survive derivation under the tight `--preset local-small` (4096-token context)
  chunk-trim budget without triggering a context-overflow warning, despite ~600 extra chars of
  category-definition prompt text.
- 156/156 tests pass across `packages/core` + `packages/cli` after this change; `npm run build`
  clean including `apps/playground`.

## Related
- [I4] — judge `unanswerable` scoping fix, load-bearing: without it, this feature alone would have
  reproduced the 100% symptom with category machinery on top instead of underneath it.
- [I7] — multi-part questions (answer split across chunks), descoped from this pass.
- [I8] — true per-topic category mixing, blocked by the "one question per chunk" derivation rule;
  descoped from this pass.
