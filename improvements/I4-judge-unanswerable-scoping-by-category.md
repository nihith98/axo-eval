# I4 — Judge `unanswerable` verdict silently dropped hard questions from scoring

- **Status:** shipped (pending release)
- **Priority:** critical — load-bearing for [I3]; without this fix, I3 ships a no-op
- **Area:** `packages/core` — `pipeline/prompts.ts` (`judgePrompt`, `unanswerableRule`),
  `pipeline/judge.ts` (`gradeOne`)
- **Reported:** 2026-07-25 — found while implementing [I3], not in the original
  `IMPROVEMENTS.md` notes
- **Shipped in:** 0.1.5 (pending)

## Fix (0.1.5)
`judgePrompt`'s `unanswerableRule()` is now scoped by question category. For `'direct'` questions,
`unanswerable` keeps its original meaning unchanged: "the excerpt doesn't contain the answer at
all — a bad question, exclude it from scoring." For `semantic-stress` / `ambiguous` / `edge-case`
questions, the rule changes: "the docs don't specify/confirm this" is now a **gradeable outcome**
(an answer that correctly says the docs don't specify is `correct`; one that confidently invents a
specific fact is `incorrect`, or `hallucinated` if it invents specifics) rather than an automatic
`unanswerable`. `unanswerable` for these categories is reserved for the excerpt being about a
genuinely different topic. `judge.ts`'s `gradeOne` threads `q.category` into the prompt.

Covered by `judge.test.ts`'s prompt-content assertions (the right category-specific rule text
reaches the judge prompt, and the `'direct'` framing is unchanged by default).

## Symptom this prevents
Semantic-stress/ambiguous/edge-case questions are *by design* about points the excerpt may not
explicitly confirm — that's what makes them harder than the original all-`'direct'` set. Without
this fix, the old `unanswerableRule` text ("use this ONLY when the excerpt itself does not
actually contain the answer") would have applied identically regardless of category, so the judge
would grade nearly every hard question `unanswerable`. `scoreCondition` drops `unanswerable`
answers from the denominator entirely (an existing, correct behavior for genuinely bad `'direct'`
questions — see the judge-quality history in `defects/D10-judge-quality-small-model.md`). The net
effect: [I3]'s new hard questions vanish from scoring, and grounded accuracy stays pinned near
100% — the exact symptom the whole category-diversity effort exists to fix, just with more
machinery sitting on top of it instead of underneath it.

## Evidence / verification gap
`judge.test.ts` proves the right prompt text reaches the judge for each category. It does **not**
prove the judge *behaves* correctly given that text — `MockClient`'s `judge()` never returns
`unanswerable` under any input, so the mock-based end-to-end test (`run-eval.test.ts`) passes
regardless of whether this fix works. Behavioral confirmation needs a live judge call against a
real `semantic-stress`/`ambiguous`/`edge-case` question. **This is the first thing to check on the
next real (non-mock) Stripe run.**

## Related
- [I3] — the feature this fix is load-bearing for.
- [I5] — judge parameter audit; documents this as the concrete gap found in `unanswerable` scoping.
