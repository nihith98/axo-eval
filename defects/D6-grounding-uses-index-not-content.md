# D6 — Grounded condition scores below cold because grounding uses the llms.txt index, not page content

- **Status:** fixed (pending release)
- **Severity:** high (inverts the tool's headline signal — grounding appears to *hurt* accuracy)
- **Area:** `packages/core` — `ingest/index.ts`, `pipeline/grounding.ts` (new), `pipeline/runner.ts`, `index.ts`
- **Reported:** 2026-07-22 — playground run against https://docs.stripe.com/ showed grounded < cold
- **Fixed in:** 0.1.3 (pending)

## Symptom
On sites whose `llms.txt` is an *index* (Stripe, most large docs), the grounded condition
scores **worse than cold**, and many target answers are unhelpful despite the docs being "provided".

## Root cause
Per the llms.txt convention, `llms.txt` is a curated **index** — an H1, a summary, then
Markdown link lists (`- [Testing](…/testing.md): Simulate payments…`). It is a *map*, not the
content. `llms-full.txt` is the optional concatenation of the actual page content.

The pipeline collapses both into one grounding blob and stuffs it whole into the system prompt
([`groundedSystem`](../packages/core/src/pipeline/prompts.ts)), truncated to the first
`maxGroundingChars` ([ingest/index.ts:102-117](../packages/core/src/ingest/index.ts)). Two
mismatches follow:

1. **Wrong artifact.** When a site has only `llms.txt` (Stripe: 93 KB of `[Title](url): desc`
   lines), we feed the *table of contents* as "authoritative documentation" and instruct the
   model to prefer it over its own knowledge. The specific fact each question tests lives inside
   a per-page `.md` file that is fetched **only** for question-derivation and never placed in
   the grounding context.
2. **No retrieval; arbitrary truncation.** Real agents read the index, pick the relevant linked
   `.md` page for the query, fetch it, and answer from it. We take the *first N chars* of the
   blob regardless of the question, so the answer is usually outside the window.

Net effect: cold answers from the model's own (decent) knowledge; grounded is forced to defer
to an index that lacks the answer, suppressing what it knew → grounding degrades accuracy.

## Evidence
- Stripe `llms-full.txt` → 404; `llms.txt` → 93 KB index of link+description lines.
- A live run reported `groundingSource: "llms.txt"`, `Grounding doc truncated to N chars (was 93283)`.
- Derived questions came from `testing.md` / `api.md`; those pages' prose was absent from the
  grounding doc.

## Proposed fix
Model the real agent loop instead of context-stuffing:
1. Parse `llms.txt` into its link index (title, url, description) — links are already parsed.
2. **Per question, retrieve** the relevant page: let the model pick from the menu (what an agent
   does) or match question ↔ title/description, then fetch that `.md` page.
3. Put the **fetched page content** (not the index) into that question's grounding context.
4. Two explicit modes recorded in `groundingSource`: `full-context` (small `llms-full.txt`
   loaded whole) vs `navigated-retrieval` (index → select → fetch page).

Because each question already carries its `sourceUrl`, this also lets the tool measure whether
the agent navigates to the right page — a more honest grounded signal than stuffing.

## Fix (shipped in 0.1.3)
New `pipeline/grounding.ts` `planGrounding()` decides grounding **from the real page
content the questions were derived from — never the `llms.txt` index**:
- Fits the budget → `full-context`: every question sees the whole content doc
  (curated `llms-full.txt` whole when present, else the concatenated pages).
- Exceeds the budget → `navigated-retrieval`: each question is grounded in the
  specific page its answer lives on (`sourceUrl` → page text), windowed around the
  source passage instead of a first-N-chars slice.

`runDualConditions` now takes a per-question grounding array; `runEval` calls
`planGrounding` and records the chosen mode in the new `EvalReport.groundingMode`
field (`full-context` | `navigated-retrieval` | `none`; additive to schema v1).
The old whole-blob truncation in `index.ts` is gone. Renderers + CLI show the mode
next to `groundingSource`.

## Evidence (fix)
- 87 unit tests green (was 83): `test/grounding.test.ts` asserts the index marker is
  never used as grounding and that the tested page fact *is* present; both modes and
  the source-page windowing are covered. `run-eval.test.ts` now asserts
  `groundingMode === 'full-context'` on the fixture.
- Deterministic before/after on an `llms.txt`-index fixture (a model with partial
  prior knowledge, judged by fact presence): grounding delta moved from **−50%**
  (index stuffed whole — grounded 0% < cold 50%, reproducing the symptom) to
  **+50%** (page content — grounded 100% > cold 50%).

## Related
- Target answers also clip at the 1024-token cap ([runner.ts](../packages/core/src/pipeline/runner.ts));
  grounded answers run longer and clip more. Consider raising/instructing conciseness alongside this fix.
- The per-topic reporting idea (categorize results by `llms.txt` section) sits on top of this fix;
  shipping it before the grounding is corrected would categorize misleading scores.
