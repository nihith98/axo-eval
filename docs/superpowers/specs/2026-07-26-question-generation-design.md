# Per-chunk question generation

Date: 2026-07-26
Status: approved, not yet implemented
Area: `packages/core/src/pipeline` (backend), `packages/core/src/report` (frontend)

## Problem

A local Ollama run against `https://listdefender.com/` with `--questions 8 --pages 5
--ctx 4096` derived **2 usable questions**, then reported *50% cold / 100% grounded /
+50% delta* from that n=2 with no caveat anywhere in `report.json`, `summary.md`,
`report.html`, or `badge.svg`.

Two independent causes produced the low yield. Fixing only the second still caps the
run at 5 questions.

### Cause 1 — the question target and the chunk budget are configured independently

`deriveQuestions` builds one prompt containing every chunk and instructs the model
(`prompts.ts`):

```
- Generate at most ${maxQuestions} questions total, at most one per chunk.
```

The run had 5 chunks, because the `local-small` preset pins `maxChunks: 5,
chunksPerPage: 1`. One question per chunk across 5 chunks is a ceiling of 5. **The
requested 8 was unreachable before a single token was generated**, and nothing in the
pipeline compares the two numbers or warns.

### Cause 2 — single-call generation, truncated output, silently accepted

All N questions come back as one JSON array from one completion, so the output token
requirement scales with N and a cut anywhere discards everything after it. The captured
raw output was 1280 chars (~320 tokens) against a requested `max_tokens` of 1024, and
ended mid-string:

```
..."quote": "ListDefender scans perform a series of tests, including: - Domain and MX
record verification\nSMTP verification\n...\n- Tag
```

The server cut the reply. `--ctx` is a **client-side assumption that is never sent to
the endpoint** — the request body in `openai.ts` is `{model, max_tokens, messages}` plus
optional temperature/seed/response_format. There is currently no mechanism to detect
that the assumption is wrong, because `openai.ts` returns
`data.choices?.[0]?.message?.content` and discards `finish_reason`, the one field that
distinguishes server-side truncation from the model stopping on its own.

### Why it passed as success

`questions.ts`:

```ts
items = parseQuestionItems(output);
if (items.length > 0) break;
```

The salvage parser recovered 2 objects from the truncated array, so the loop exited on
its first iteration as a success. The empty-output shrink-and-retry path and the
JSON-only corrective retry below it only fire on **total** failure. Partial success is
indistinguishable from success, so none of the existing derivation hardening engages on
what turns out to be the dominant real-world failure mode.

## Approach

`--questions N` becomes the authoritative input; the chunk budget is derived from it.
The unit of generation becomes the chunk — one LLM call per chunk asking for exactly one
question — with a global stop at N and a chunk oversupply so N stays reachable when
individual chunks fail.

Rejected alternatives:

- **N questions per page.** Buys page diversity that round-robin chunking already
  provides, and reintroduces multi-question-per-call output truncation.
- **N questions per chunk.** A ~1200-char chunk rarely holds N distinct answerable
  facts; yield degrades into padding and near-duplicates.

## Module layout

`questions.ts` is 505 lines spanning chunking, product naming, parsing, and
orchestration; this change adds budget planning, per-chunk derivation, and fuzzy dedup.
Split into `pipeline/questions/`:

| File | Responsibility |
|---|---|
| `chunking.ts` | `splitIntoChunks`, `chunkPages`, `isLinkLike`, `linkTextRatio`, `jaccard`, `wordSet` |
| `naming.ts` | `productNameFromTitle`, `productNameFromHost`, `qualifyQuestion`, `DEICTIC` |
| `derive.ts` | `planChunkBudget`, the per-chunk loop, dedup, shortfall accounting |
| `index.ts` | Re-exports, so `@axo/core`'s existing surface is unchanged |

`chunking.ts` and `naming.ts` are pure moves. `questions.test.ts` passing untouched is
the check that the split was mechanical.

## Chunk budget derived from the question target

New pure function in `derive.ts`:

```ts
export function planChunkBudget(
  maxQuestions: number,
  pageCount: number,
  opts: ChunkingOptions,
): { maxChunks: number; maxChunksPerPage: number; warnings: string[] }
```

```
targetChunks     = ceil(maxQuestions * CHUNK_MARGIN)      // CHUNK_MARGIN = 1.5
maxChunks        = opts.maxChunks        ?? targetChunks
maxChunksPerPage = opts.maxChunksPerPage ?? max(1, ceil(targetChunks / pageCount))
```

The margin exists so chunks that yield nothing (unparseable reply, quote too short,
near-duplicate) do not force a shortfall. Without it, any single chunk failure
guarantees the target is missed.

`planChunkBudget` always supplies both values to `chunkPages`, so `DEFAULTS.maxChunks`
(24) and `DEFAULTS.maxChunksPerPage` (3) become dead fallbacks on this path. Leave them
in `DEFAULTS` for direct `chunkPages` callers and tests, but they no longer influence a
real run.

`ChunkingOptions` already uses `undefined` for "unset", so `opts.maxChunks !== undefined`
*is* the explicit-override signal — no new plumbing. Explicit flags still win, matching
existing preset behaviour, but now warn when they make the target unreachable:

> `--max-chunks 5 caps derivation at 5 question(s), below the 8 requested. Raise
> --max-chunks or lower --questions.`

### `local-small` preset change

The preset in `packages/cli/src/cli.ts` currently sets:

```ts
'local-small': { questions: 6, pages: 10, chunkSize: 800, maxChunks: 5,
                 chunksPerPage: 1, groundingChars: 3000, contextTokens: 4096 },
```

`maxChunks` and `chunksPerPage` are removed so they derive. Left as explicit they would
read as user overrides, firing the unreachable-target warning on every local run while
still capping the yield. The remaining keys are genuinely context-window-driven and stay.

`--questions 8 --pages 5` then yields 12 target chunks at 3 per page — 12 chunks
available to produce 8 questions.

## Per-chunk derivation

Sequential, matching the existing per-question loop in `runner.ts`. No concurrency knob:
it is safe for a single local GPU, and derivation is roughly a quarter of a run's LLM
calls. Each call receives one chunk and requests one question.

`prompts.ts` gains `singleQuestionPrompt(chunkText, sourceUrl, category, productName)`,
returning a single JSON object rather than an array:

```json
{"question": "...", "quote": "...", "category": "semantic-stress"}
```

`chunkIndex` is gone — the caller knows which chunk it sent. The quote-containment check
survives but is demoted from **attribution** to **validation**: a quote absent from the
chunk means the model invented it, so the question is dropped. This removes the
"models frequently misnumber" reattribution logic entirely.

Prompt size per call falls from ~2090 to ~700 tokens; output need from ~1000 to ~100.
`planCompletion` still applies, now with real headroom on both sides of the window.

`questionPrompt` is replaced by `singleQuestionPrompt` and removed from `index.ts`'s
exports. `EvalReport` is untouched, so the versioned public contract is unaffected; this
is a breaking change to the 0.x library surface only, and takes a minor version bump.

### Per-chunk retry policy

Per chunk: unparseable reply → one JSON-only corrective retry; empty reply → one plain
retry (the chunk is already small, so shrinking it further is not meaningful). Then give
up on that chunk and continue. One bad chunk costs one question, not the run.

The partial-success bug closes by construction: each call yields 0 or 1 item, so there is
no batch-level "partial" state for a `length > 0` check to misread.

## Categories: assigned, echoed, and verified

The existing "Use a MIX across the set — don't make them all direct" instruction only
works because one call sees the whole set. Independent per-chunk calls cannot observe a
global distribution, so the pipeline assigns each chunk a target category round-robin
over `QUESTION_CATEGORIES` and instructs the model to produce that category.

This is likely stronger than the current instruction — `questions.ts` already warns that
small models ignore the `category` field — but it introduces a new failure mode: a
question labelled `semantic-stress` because the pipeline *asked* for it, when the model
returned a plain direct question, fabricates diversity in `scores.*.byCategory`.

So the model still echoes `category` back, and disagreement is counted. The denominator is
chunks that returned a parseable question, not all chunks — a chunk that failed outright
says nothing about category compliance. When disagreement exceeds half of that
denominator:

> `The question model returned a different category than requested on 7 of 12 chunk(s);
> byCategory reflects requested categories and may overstate question difficulty.`

The label stored on the question is the **requested** category. The warning is what keeps
that honest, and it is detectable rather than an unverifiable claim.

This replaces the existing all-`direct` warning, which becomes unreachable once
categories are assigned round-robin.

## Dedup

`seenQuestions` is exact-match on normalized text. Twelve independent calls over
boilerplate-heavy pages produce near-identical-but-not-identical questions that slip
through it. Add fuzzy matching using the `jaccard` helper already in the module, at the
same `0.8` threshold used for chunk similarity. Near-duplicates count toward shortfall
accounting rather than disappearing silently.

## `finish_reason` capture

`LlmClient.complete` returns `Promise<string>` today. Widen to:

```ts
export interface CompletionResult {
  text: string;
  finishReason?: string;
}
```

`LlmClient` is not in `index.ts`'s export list, so this is internal: `openai.ts`,
`mock.ts`, `derive.ts`, `judge.ts`, `runner.ts`. `finish_reason: "length"` on a
derivation call produces:

> `Chunk 3: the question model's reply was cut off by the server's output limit
> (finish_reason=length). Your --ctx setting may exceed the endpoint's actual context
> window (Ollama's num_ctx defaults to 4096 and counts the prompt).`

This is both the diagnostic that was missing and the only available signal that `--ctx`
disagrees with the server.

## Shortfall accounting

Every chunk that yields no question records a reason: `unparseable`, `truncated`,
`quote-too-short`, `quote-not-in-chunk`, `near-duplicate`, `empty`. These aggregate into
one warning rather than one per chunk:

> `Derived 6 of 8 requested questions from 12 chunk(s). 6 chunk(s) yielded nothing:
> 3 near-duplicate, 2 quote-too-short, 1 truncated.`

The run still succeeds. Degrade-and-warn is the pipeline's stated failure policy, and the
existing hard failure when zero questions survive is unchanged.

## Low-confidence marking in the renderers

No `EvalReport` schema change is required. `config.maxQuestions` and
`scores.<condition>.graded` are both already present in `report.json`, so the renderers
have everything they need.

Export one shared threshold const (`LOW_CONFIDENCE_GRADED = 5`) so the three renderers
cannot drift. The marker applies to the whole report when **either** condition's `graded`
count is below the threshold — a delta is only as trustworthy as its weaker side. When
`min(scores.cold.graded, scores.grounded.graded) < LOW_CONFIDENCE_GRADED`:

- `summary.md` and `report.html` — a `Graded` column plus an explicit note beside the
  numbers, not only in the warnings block:

  > Low confidence: only 2 of 8 requested questions were graded. Treat the +50% delta as
  > indicative, not measured.

- `badge.svg` — a `?` suffix on the value (`100%?`).

Scores are always shown and never suppressed. The reader is told what they rest on.

## Testing

| Test | What it locks down |
|---|---|
| `planChunkBudget` units | Derived values, explicit overrides, unreachable-target warning |
| Single-object parse units | Valid, fenced, `{question:{…}}`-wrapped, prose, empty |
| Fuzzy dedup unit | Near-duplicates caught at 0.8, distinct questions kept |
| `--questions 8` → 8 questions | Integration on the 5-page fixture via `MockClient`. The test that would have caught this bug. |
| `mock:truncating` regression | New mock behaviour returning JSON cut mid-string with `finishReason: 'length'`. Asserts the run completes, both truncation and shortfall warnings fire, and n < requested. |
| Renderer units | Low-confidence marker present below threshold, absent above |

`questions.test.ts` must pass unchanged after the module split.
`prompt-robustness.test.ts` and `mock.ts`'s prompt-marker routing both need updating for
`singleQuestionPrompt`. CI still makes no live LLM calls.

## Work split

Per `CLAUDE.md`'s agent mapping, implementation spans two areas:

- **`axo-backend`** (skills: `axo-eval-pipeline`, `axo-report-format`) — everything under
  `packages/core/src/pipeline` and `packages/core/src/llm`, plus the `local-small` preset
  in `packages/cli/src/cli.ts`.
- **`axo-frontend`** (skills: `axo-playground-ui`, `axo-report-format`) — the
  low-confidence marker in `report/markdown.ts`, `report/html.ts`, `report/badge.ts`.

## Out of scope

Two defects were confirmed during this investigation and deliberately excluded; each
needs its own spec.

**Per-role endpoint configuration.** `OpenAiCompatClient`'s constructor reads the global
`LLM_BASE_URL` / `LLM_API_KEY`, and `createClient(spec)` accepts only a model string, so
the question, target, and judge roles cannot point at different endpoints — only at
different models on one endpoint. The fix threads an endpoint config through
`createClient` alongside the model, with matching CLI flags.

**Grounding window vs. judge excerpt asymmetry.** With `--ctx 4096`,
`groundingBudgetChars` caps grounding at 2000 chars while chunks were ~1200. The target
answers from a 2000-char window of the **full page** (`grounding.ts`), while the judge
sees only the ~1200-char **chunk** as `sourceContext`. The target can therefore answer
correctly from page text the judge never sees, and the judge cannot confirm it.
`judgePrompt`'s "extra detail beyond the excerpt does NOT by itself make an answer
partial" rule partially compensates — which is likely why the observed run showed no
false hallucination flags — but the asymmetry is structural, not prompt-fixable, and
widens as `--grounding-chars` grows relative to `--chunk-size`. The fix is giving the
judge the same window the target saw.
