# Per-Chunk Question Generation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make `--questions N` actually produce N questions by deriving the chunk budget from N and generating one question per chunk in its own LLM call, and stop the report presenting statistically meaningless scores without a caveat.

**Architecture:** `deriveQuestions` currently builds one prompt containing every chunk and asks for a JSON array of N questions. Two things break: the chunk budget is configured independently of N (so N can be unreachable by construction), and one truncated completion discards every question after the cut while the salvage parser's partial recovery reads as success. This plan derives the chunk budget from N with a 1.5x margin, replaces the single batch call with one call per chunk returning a single JSON object, captures `finish_reason` so server-side truncation is detectable, aggregates per-chunk failures into one shortfall warning, and marks low-confidence scores in all three renderers.

**Tech Stack:** TypeScript (ESM, `tsc -b` project references), vitest, npm workspaces. No new dependencies.

**Spec:** `docs/superpowers/specs/2026-07-26-question-generation-design.md`

**Agent mapping** (per `CLAUDE.md`): Tasks 1-8 and 10 are `axo-backend` work — load the `axo-eval-pipeline` and `axo-report-format` skills before starting. Task 9 is `axo-frontend` work — load `axo-playground-ui` and `axo-report-format`.

## Global Constraints

- `EvalReport` is a versioned public contract (`schemaVersion: 1`) — renderers adapt to it, never reshape it. **No task in this plan changes `EvalReport`.**
- All LLM calls go through the `LlmClient` interface and speak the OpenAI-compatible open standard. Never add a provider SDK dependency.
- Mock mode (`--mock`) must always work with zero API keys.
- CI never calls live LLM APIs. Every test in this plan uses a stub or `MockClient`.
- Run tests with `npm test` (vitest, from the repo root). Build with `npm run build`.
- Branch `feat/question-generation-per-chunk` is already checked out with the spec committed.
- `CHUNK_MARGIN = 1.5`, `QUESTION_SIMILARITY_THRESHOLD = 0.8`, `LOW_CONFIDENCE_GRADED = 5` — exact values, defined once each, imported everywhere else.
- Do not reference `TASKS.md` or `test-runs/` from any tracked file. Both are gitignored; a tracked reference to them is a broken link for everyone else.
- **Test fixture chunk counts, measured against the current `chunkPages` — do not re-derive them.** With the shared `prose(tag, 60)` helper at the default `chunkSize: 2400`, each page yields exactly 3 usable chunks after the word-count, link-ratio, and similarity gates. So: the 5-page fixture at `planChunkBudget(8, 5)` = `{maxChunks: 12, maxChunksPerPage: 3}` → **12 chunks**; the 2-page fixture at `planChunkBudget(4, 2)` = `{6, 3}` → **6 chunks**; at `planChunkBudget(3, 2)` = `{5, 3}` → **5 chunks**. Every question-count assertion in Tasks 3 and 5-8 depends on these.

## File Structure

**Created:**

| File | Responsibility |
|---|---|
| `packages/core/src/pipeline/questions/chunking.ts` | Page → chunk splitting and quality gates. Moved verbatim from `questions.ts`. |
| `packages/core/src/pipeline/questions/naming.ts` | Product-name derivation and deictic rewriting. Moved verbatim from `questions.ts`. |
| `packages/core/src/pipeline/questions/derive.ts` | Chunk budget planning, the per-chunk derivation loop, dedup, shortfall accounting. |
| `packages/core/src/pipeline/questions/index.ts` | Re-exports, so `@axo/core`'s existing import paths keep working. |
| `packages/core/test/chunk-budget.test.ts` | `planChunkBudget` units. |
| `packages/core/test/derive-single.test.ts` | `parseSingleQuestion` + per-chunk loop units. |
| `packages/core/test/low-confidence.test.ts` | Renderer low-confidence marker units. |

**Deleted:**

| File | Why |
|---|---|
| `packages/core/src/pipeline/questions.ts` | Contents move into `questions/`. |

**Modified:**

| File | Change |
|---|---|
| `packages/core/src/llm/client.ts` | `complete()` returns `CompletionResult` instead of `string`. |
| `packages/core/src/llm/openai.ts` | Read and return `finish_reason`. |
| `packages/core/src/llm/mock.ts` | Return `CompletionResult`; single-question generation; new `mock:truncating` behavior. |
| `packages/core/src/pipeline/judge.ts` | Destructure `.text` from `complete()`. |
| `packages/core/src/pipeline/runner.ts` | Destructure `.text` from `complete()`. |
| `packages/core/src/pipeline/prompts.ts` | Add `singleQuestionPrompt` + `SINGLE_QUESTION_MARKER`; remove `questionPrompt` + `QUESTION_PROMPT_MARKER`. |
| `packages/core/src/types.ts` | Add `DerivationCall` and swap the audit's derivation fields for `derivationCalls`. |
| `packages/core/src/index.ts` | Swap `questionPrompt` export for `singleQuestionPrompt`; update `questions.js` import paths. |
| `packages/core/src/report/badge.ts` | `LOW_CONFIDENCE_GRADED`, `isLowConfidence`, `?` value suffix. |
| `packages/core/src/report/markdown.ts` | `Graded` column + low-confidence note. |
| `packages/core/src/report/html.ts` | Low-confidence banner + CSS. |
| `packages/cli/src/cli.ts` | Drop `maxChunks`/`chunksPerPage` from the `local-small` preset. |
| `packages/core/test/questions.test.ts` | Import path; drop batch-only tests; add per-chunk equivalents. |
| `packages/core/test/prompt-robustness.test.ts` | New marker, single-object payloads. |

---

### Task 1: Capture `finish_reason` from the LLM layer

`openai.ts` returns only `message.content`, discarding `finish_reason` — the one field that distinguishes a server-side truncation from the model stopping on its own. Every later task's warning about truncation depends on this.

**Files:**
- Modify: `packages/core/src/llm/client.ts:1-30` (add `CompletionResult`, change `LlmClient.complete`)
- Modify: `packages/core/src/llm/openai.ts:37-79`
- Modify: `packages/core/src/llm/mock.ts:30-43`
- Modify: `packages/core/src/pipeline/judge.ts:85`
- Modify: `packages/core/src/pipeline/runner.ts:72`
- Modify: `packages/core/src/pipeline/questions.ts:396`
- Test: `packages/core/test/openai-client.test.ts`

**Interfaces:**
- Consumes: nothing (first task).
- Produces: `CompletionResult { text: string; finishReason?: string }` exported from `packages/core/src/llm/client.ts`. `LlmClient.complete(params: CompleteParams): Promise<CompletionResult>`. Every later task destructures `.text`.

- [ ] **Step 1: Write the failing test**

Append to `packages/core/test/openai-client.test.ts`. Note the existing `okResponse` helper does not set `finish_reason`, so add a second helper rather than editing it:

```typescript
const okResponseWith = (content: string, finish_reason?: string) =>
  ({
    ok: true,
    status: 200,
    json: async () => ({ choices: [{ message: { content }, finish_reason }] }),
    text: async () => '',
  }) as unknown as Response;

describe('OpenAiCompatClient finish_reason', () => {
  it('returns the text and the provider finish_reason', async () => {
    const client = await localClient();
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(okResponseWith('partial out', 'length'));

    const result = await client.complete({ prompt: 'hi' });

    expect(result.text).toBe('partial out');
    expect(result.finishReason).toBe('length');
  });

  it('returns empty text and undefined finishReason when the choice is missing', async () => {
    const client = await localClient();
    vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ choices: [] }),
      text: async () => '',
    } as unknown as Response);

    const result = await client.complete({ prompt: 'hi' });

    expect(result.text).toBe('');
    expect(result.finishReason).toBeUndefined();
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run packages/core/test/openai-client.test.ts -t finish_reason`
Expected: FAIL — `result.text` is undefined, because `complete()` still resolves to a bare string.

- [ ] **Step 3: Add `CompletionResult` and change the interface**

In `packages/core/src/llm/client.ts`, add above `export interface LlmClient`:

```typescript
/** One completion's output plus the provider's stop reason. */
export interface CompletionResult {
  text: string;
  /**
   * Provider stop reason, verbatim. `"length"` means the reply was cut off by
   * the output cap — the only signal available that a client-side `--ctx`
   * assumption disagrees with the endpoint's real context window, since `--ctx`
   * itself is never sent to the server.
   */
  finishReason?: string;
}
```

Then change the interface method:

```typescript
export interface LlmClient {
  readonly model: string;
  complete(params: CompleteParams): Promise<CompletionResult>;
}
```

- [ ] **Step 4: Return the finish reason from the real client**

In `packages/core/src/llm/openai.ts`, change the import on line 1:

```typescript
import type { CompleteParams, CompletionResult, LlmClient } from './client.js';
```

Change the method signature (line 44) from `}: CompleteParams): Promise<string> {` to:

```typescript
  }: CompleteParams): Promise<CompletionResult> {
```

Replace the response-reading block at the end of `complete` (lines 75-78):

```typescript
    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string }; finish_reason?: string }>;
    };
    const choice = data.choices?.[0];
    return { text: choice?.message?.content ?? '', finishReason: choice?.finish_reason };
```

- [ ] **Step 5: Update the mock client**

In `packages/core/src/llm/mock.ts`, change the import on line 1:

```typescript
import type { CompleteParams, CompletionResult, LlmClient } from './client.js';
```

Replace the whole `complete` method (lines 30-43) with a thin wrapper over the existing routing, so the routing logic stays one place:

```typescript
  async complete(params: CompleteParams): Promise<CompletionResult> {
    return { text: this.route(params), finishReason: 'stop' };
  }

  private route({ system, prompt }: CompleteParams): string {
    if (prompt.includes(QUESTION_PROMPT_MARKER)) {
      // "bad-questions" behavior simulates a provider that returns
      // unparseable output (tests the error-surfacing path).
      if (this.model === 'mock:bad-questions') {
        return 'I am sorry, I cannot produce JSON right now.';
      }
      return this.generateQuestions(prompt);
    }
    if (prompt.includes(JUDGE_PROMPT_MARKER)) {
      return this.judge(prompt);
    }
    return this.answer(prompt, system);
  }
```

- [ ] **Step 6: Update the three call sites**

`packages/core/src/pipeline/runner.ts:72` — append `.text` before `.trim()`:

```typescript
      text = (await target.complete({ system, prompt: question, maxTokens, temperature, seed })).text.trim();
```

`packages/core/src/pipeline/judge.ts:85` — change `const output = await judge.complete({` to destructure:

```typescript
      const { text: output } = await judge.complete({
```

`packages/core/src/pipeline/questions.ts:396` — change `output = await client.complete({` to:

```typescript
      ({ text: output } = await client.complete({
```

and close it with `}));` instead of `});`. (This site is rewritten entirely in Task 5; this keeps the build green in between.)

- [ ] **Step 7: Run the full suite**

Run: `npm test`
Expected: PASS. Any stub `LlmClient` in the existing tests that returns a bare string is now a type error — fix each by wrapping: `complete: async () => ({ text: response })`. The known ones are `stubClient` in `questions.test.ts:9-12`, `styledClient`/`proseAlwaysClient` in `prompt-robustness.test.ts`, and the inline `target` stub in `prompt-robustness.test.ts`'s answer-budgeting test.

- [ ] **Step 8: Verify the build**

Run: `npm run build`
Expected: exit 0, no type errors.

- [ ] **Step 9: Commit**

```bash
git add packages/core/src/llm packages/core/src/pipeline packages/core/test
git commit -m "feat(core): capture finish_reason from LlmClient completions

complete() returned a bare string, discarding finish_reason - the only
signal that a reply was cut off by the server's output cap. Widen the
return to CompletionResult { text, finishReason }."
```

---

### Task 2: Split `questions.ts` into a `questions/` module

Pure mechanical move, no behavior change. `questions.test.ts` passing with only an import-path edit is the proof the move was mechanical. Doing this before the rewrite keeps Task 5's diff readable.

**Files:**
- Create: `packages/core/src/pipeline/questions/chunking.ts`
- Create: `packages/core/src/pipeline/questions/naming.ts`
- Create: `packages/core/src/pipeline/questions/derive.ts`
- Create: `packages/core/src/pipeline/questions/index.ts`
- Delete: `packages/core/src/pipeline/questions.ts`
- Modify: `packages/core/src/index.ts:3,31`
- Modify: `packages/core/test/questions.test.ts:2`
- Modify: `packages/core/test/prompt-robustness.test.ts:2`

**Interfaces:**
- Consumes: `CompletionResult` from Task 1.
- Produces: `packages/core/src/pipeline/questions/index.ts` re-exporting `chunkPages`, `deriveQuestions`, `qualifyQuestion`, `productNameFromTitle`, `productNameFromHost`, and the types `Chunk` / `ChunkingOptions`. `chunking.ts` additionally exports `jaccard`, `wordSet`, and `normalize` for reuse by `derive.ts` in Task 7.

- [ ] **Step 1: Create `chunking.ts`**

Move these from `questions.ts` verbatim: the `Chunk` interface, `ChunkingOptions` interface, `normalize`, `wordCount`, `wordSet`, `jaccard`, `LINK_LABEL_MAX_WORDS`, `isLinkLike`, `linkTextRatio`, `wordWrap`, `splitLongLine`, `splitIntoChunks`, `chunkPages`. Keep every doc comment.

Header of the new file:

```typescript
import { DEFAULTS, type IngestedPage } from '../../types.js';
```

Export `Chunk`, `ChunkingOptions`, `chunkPages`, `normalize`, `wordSet`, `jaccard`. Leave the rest module-private.

Note the relative depth changed: imports that were `'../types.js'` become `'../../types.js'`.

- [ ] **Step 2: Create `naming.ts`**

Move verbatim: `DEICTIC`, `qualifyQuestion`, `productNameFromTitle`, `HOST_STOPWORDS`, `productNameFromHost`. No imports needed. Export all four public symbols.

- [ ] **Step 3: Create `derive.ts`**

Move everything else verbatim: `RawQuestion`, `CATEGORY_SET`, `normalizeCategory`, `coerceToArray`, `isUsable`, `usableCount`, `parseQuestionItems`, `sampleKeys`, `deriveQuestions`.

Header:

```typescript
import type { LlmClient } from '../../llm/client.js';
import { extractJson, extractJsonObjects } from '../../llm/client.js';
import { JSON_ONLY_RETRY, questionPrompt } from '../prompts.js';
import { estimateTokens, planCompletion, PROMPT_SAFE_FRACTION } from '../budget.js';
import { chunkPages, normalize, type Chunk, type ChunkingOptions } from './chunking.js';
import { qualifyQuestion } from './naming.js';
import {
  DEFAULTS,
  QUESTION_CATEGORIES,
  type DerivedQuestion,
  type EvalAudit,
  type IngestedPage,
  type QuestionCategory,
} from '../../types.js';
```

- [ ] **Step 4: Create `index.ts`**

```typescript
export { chunkPages, type Chunk, type ChunkingOptions } from './chunking.js';
export { qualifyQuestion, productNameFromTitle, productNameFromHost } from './naming.js';
export { deriveQuestions } from './derive.js';
```

- [ ] **Step 5: Delete the old file and repoint imports**

```bash
git rm packages/core/src/pipeline/questions.ts
```

In `packages/core/src/index.ts`, both line 3 and line 31 import from `'./pipeline/questions.js'`. Node ESM resolves a directory import only via its `index.js`, and this codebase uses explicit extensions, so change both to `'./pipeline/questions/index.js'`.

In `packages/core/test/questions.test.ts:2` and `packages/core/test/prompt-robustness.test.ts:2`, change `'../src/pipeline/questions.js'` to `'../src/pipeline/questions/index.js'`.

- [ ] **Step 6: Run the full suite — this is the proof the move was mechanical**

Run: `npm test`
Expected: PASS, with **zero** test-body changes beyond the import paths in Step 5. If a test needed its assertions edited, something was changed during the move — revert and redo it verbatim.

- [ ] **Step 7: Verify the build**

Run: `npm run build`
Expected: exit 0.

- [ ] **Step 8: Commit**

```bash
git add packages/core/src/pipeline packages/core/src/index.ts packages/core/test
git commit -m "refactor(core): split questions.ts into a questions/ module

Pure move ahead of the per-chunk derivation rewrite. chunking.ts,
naming.ts, and derive.ts each have one responsibility; index.ts keeps
the existing import surface. No behavior change - questions.test.ts
passes with only an import-path edit."
```

---

### Task 3: Derive the chunk budget from `--questions`

This fixes cause 1 on its own. With `local-small`'s `maxChunks: 5, chunksPerPage: 1` and the prompt's "at most one per chunk", `--questions 8` had a hard ceiling of 5 before a token was generated.

**Files:**
- Modify: `packages/core/src/pipeline/questions/derive.ts`
- Modify: `packages/cli/src/cli.ts:65-73`
- Test: `packages/core/test/chunk-budget.test.ts` (create)

**Interfaces:**
- Consumes: `ChunkingOptions` from `./chunking.js` (Task 2).
- Produces: `export const CHUNK_MARGIN = 1.5` and
  `export function planChunkBudget(maxQuestions: number, pageCount: number, opts: ChunkingOptions): { maxChunks: number; maxChunksPerPage: number; warnings: string[] }`
  from `packages/core/src/pipeline/questions/derive.ts`. Task 5's loop calls it.

- [ ] **Step 1: Write the failing tests**

Create `packages/core/test/chunk-budget.test.ts`:

```typescript
import { describe, expect, it } from 'vitest';
import { planChunkBudget } from '../src/pipeline/questions/derive.js';

describe('planChunkBudget', () => {
  it('derives an oversupply of chunks from the question target', () => {
    // 8 questions * 1.5 margin = 12 chunks, spread over 5 pages = 3 per page.
    const plan = planChunkBudget(8, 5, {});
    expect(plan.maxChunks).toBe(12);
    expect(plan.maxChunksPerPage).toBe(3);
    expect(plan.warnings).toEqual([]);
  });

  it('always allows at least one chunk per page', () => {
    // 2 questions -> 3 chunks over 10 pages would round to 0 per page.
    const plan = planChunkBudget(2, 10, {});
    expect(plan.maxChunksPerPage).toBe(1);
  });

  it('honors an explicit maxChunks override', () => {
    const plan = planChunkBudget(8, 5, { maxChunks: 20 });
    expect(plan.maxChunks).toBe(20);
  });

  it('warns when an explicit maxChunks makes the target unreachable', () => {
    const plan = planChunkBudget(8, 5, { maxChunks: 5 });
    expect(plan.maxChunks).toBe(5);
    expect(plan.warnings).toHaveLength(1);
    expect(plan.warnings[0]).toContain('--max-chunks 5');
    expect(plan.warnings[0]).toContain('below the 8 requested');
  });

  it('warns when an explicit chunks-per-page makes the target unreachable', () => {
    // 1 chunk from each of 5 pages = 5 chunks, below the 8 requested.
    const plan = planChunkBudget(8, 5, { maxChunksPerPage: 1 });
    expect(plan.maxChunksPerPage).toBe(1);
    expect(plan.warnings).toHaveLength(1);
    expect(plan.warnings[0]).toContain('--chunks-per-page 1');
    expect(plan.warnings[0]).toContain('below the 8 requested');
  });

  it('does not warn when explicit overrides still reach the target', () => {
    const plan = planChunkBudget(4, 2, { maxChunks: 10, maxChunksPerPage: 5 });
    expect(plan.warnings).toEqual([]);
  });

  it('handles a single-page site without dividing by zero', () => {
    const plan = planChunkBudget(6, 1, {});
    expect(plan.maxChunks).toBe(9);
    expect(plan.maxChunksPerPage).toBe(9);
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run packages/core/test/chunk-budget.test.ts`
Expected: FAIL — `planChunkBudget is not a function`.

- [ ] **Step 3: Implement `planChunkBudget`**

Add to `packages/core/src/pipeline/questions/derive.ts`:

```typescript
/**
 * Chunks derived per requested question. The surplus absorbs chunks that yield
 * nothing (unparseable reply, quote too short, near-duplicate); without it any
 * single chunk failure guarantees the question target is missed.
 */
export const CHUNK_MARGIN = 1.5;

/**
 * Size the chunk budget from the question target instead of configuring the two
 * independently. Previously `--questions 8` against a 5-chunk budget was
 * unreachable by construction — one question per chunk caps at 5 — and nothing
 * compared the numbers. Explicit `--max-chunks` / `--chunks-per-page` still win
 * (consistent with how presets behave), but now say so when they cap the run
 * below what was asked for.
 */
export function planChunkBudget(
  maxQuestions: number,
  pageCount: number,
  opts: ChunkingOptions,
): { maxChunks: number; maxChunksPerPage: number; warnings: string[] } {
  const pages = Math.max(1, pageCount);
  const targetChunks = Math.ceil(maxQuestions * CHUNK_MARGIN);
  const maxChunks = opts.maxChunks ?? targetChunks;
  const maxChunksPerPage = opts.maxChunksPerPage ?? Math.max(1, Math.ceil(targetChunks / pages));

  const warnings: string[] = [];
  if (opts.maxChunks !== undefined && opts.maxChunks < maxQuestions) {
    warnings.push(
      `--max-chunks ${opts.maxChunks} caps derivation at ${opts.maxChunks} question(s), ` +
        `below the ${maxQuestions} requested. Raise --max-chunks or lower --questions.`,
    );
  }
  if (opts.maxChunksPerPage !== undefined && opts.maxChunksPerPage * pages < maxQuestions) {
    warnings.push(
      `--chunks-per-page ${opts.maxChunksPerPage} across ${pages} page(s) caps derivation at ` +
        `${opts.maxChunksPerPage * pages} question(s), below the ${maxQuestions} requested. ` +
        `Raise --chunks-per-page / --pages, or lower --questions.`,
    );
  }
  return { maxChunks, maxChunksPerPage, warnings };
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run packages/core/test/chunk-budget.test.ts`
Expected: PASS, 7 tests.

- [ ] **Step 5: Wire it into `deriveQuestions`**

In `derive.ts`, replace the `let chunks = chunkPages(pages, opts);` line with:

```typescript
  const budget = planChunkBudget(maxQuestions, pages.length, opts);
  warnings.push(...budget.warnings);
  let chunks = chunkPages(pages, {
    ...opts,
    maxChunks: budget.maxChunks,
    maxChunksPerPage: budget.maxChunksPerPage,
  });
```

`planChunkBudget` now always supplies both values, so `DEFAULTS.maxChunks` (24) and `DEFAULTS.maxChunksPerPage` (3) become dead fallbacks on this path. Leave them in `DEFAULTS` — `chunkPages` is called directly by tests — but they no longer influence a real run.

- [ ] **Step 6: Fix the `local-small` preset**

In `packages/cli/src/cli.ts`, the preset at lines 65-73 currently reads:

```typescript
  'local-small': {
    questions: 6,
    pages: 10,
    chunkSize: 800,
    maxChunks: 5,
    chunksPerPage: 1,
    groundingChars: 3000,
    contextTokens: 4096,
  },
```

Remove the `maxChunks` and `chunksPerPage` lines so they derive. Left in place they read as user overrides, firing the unreachable-target warning on every local run *and* still capping the yield. The remaining keys are genuinely context-window-driven:

```typescript
  'local-small': {
    questions: 6,
    pages: 10,
    chunkSize: 800,
    groundingChars: 3000,
    contextTokens: 4096,
  },
```

Also update the preset description in `LOCAL_LLAMA_TESTING.md` (the line reading ``` `local-small` sets: `questions=6`, `pages=10`, `chunk-size=800`, `max-chunks=5`, `chunks-per-page=1`, `grounding-chars=3000`, `ctx=4096`. ```) to drop the two removed keys:

```markdown
`local-small` sets: `questions=6`, `pages=10`, `chunk-size=800`,
`grounding-chars=3000`, `ctx=4096`. The chunk budget derives from `--questions`.
```

- [ ] **Step 7: Write the end-to-end yield test**

Add to `packages/core/test/questions.test.ts`, inside the existing `describe('deriveQuestions', ...)` block. This is the test that would have caught cause 1:

```typescript
  it('derives the full requested count when the docs have enough content', async () => {
    // Five distinct pages, each long enough for several chunks. MockClient
    // returns one question per chunk, so the only thing that can cap the
    // result below 8 is the chunk budget.
    const { MockClient } = await import('../src/llm/mock.js');
    const site = Array.from({ length: 5 }, (_, p) =>
      page(`https://e.com/p${p}`, prose(`page${p}`, 60)),
    );
    const warnings: string[] = [];
    const questions = await deriveQuestions(new MockClient(), site, 8, warnings);
    expect(questions).toHaveLength(8);
  });
```

- [ ] **Step 8: Run the full suite**

Run: `npm test`
Expected: PASS. The new yield test proves the ceiling is gone.

- [ ] **Step 9: Commit**

```bash
git add packages/core/src/pipeline/questions/derive.ts packages/core/test packages/cli/src/cli.ts LOCAL_LLAMA_TESTING.md
git commit -m "fix(core): derive the chunk budget from --questions

--questions and --max-chunks were configured independently, so
'--questions 8' against local-small's 5-chunk budget was unreachable by
construction (one question per chunk caps at 5) with no warning. The
budget now derives from the question target with a 1.5x margin;
explicit overrides still win but warn when they cap below the ask.
local-small stops pinning maxChunks/chunksPerPage."
```

---

### Task 4: `singleQuestionPrompt` and single-object parsing

Adds the prompt and parser for one-question-per-call. Not wired in yet — Task 5 does the swap. Splitting them keeps the parser's edge cases under test before the loop depends on them.

**Files:**
- Modify: `packages/core/src/pipeline/prompts.ts`
- Modify: `packages/core/src/pipeline/questions/derive.ts`
- Test: `packages/core/test/derive-single.test.ts` (create)

**Interfaces:**
- Consumes: `QUESTION_CATEGORIES`, `QuestionCategory` from `../../types.js`.
- Produces:
  - `export const SINGLE_QUESTION_MARKER = 'You are generating one realistic developer question'` from `prompts.ts`
  - `export const singleQuestionPrompt: (chunkText: string, sourceUrl: string, category: QuestionCategory, productName?: string) => string` from `prompts.ts`
  - `export interface RawQuestion { question: string; quote: string; category?: string }` and
    `export function parseSingleQuestion(output: string): RawQuestion | undefined` from `derive.ts`

- [ ] **Step 1: Write the failing tests**

Create `packages/core/test/derive-single.test.ts`:

```typescript
import { describe, expect, it } from 'vitest';
import { parseSingleQuestion } from '../src/pipeline/questions/derive.js';
import { singleQuestionPrompt, SINGLE_QUESTION_MARKER } from '../src/pipeline/prompts.js';

const OBJ = { question: 'What is the rate limit?', quote: 'The limit is 120 rpm.', category: 'direct' };

describe('parseSingleQuestion', () => {
  it('parses a bare JSON object', () => {
    expect(parseSingleQuestion(JSON.stringify(OBJ))).toMatchObject(OBJ);
  });

  it('parses a single-element array (models often wrap anyway)', () => {
    expect(parseSingleQuestion(JSON.stringify([OBJ]))).toMatchObject(OBJ);
  });

  it('parses a fenced object', () => {
    expect(parseSingleQuestion('```json\n' + JSON.stringify(OBJ) + '\n```')).toMatchObject(OBJ);
  });

  it('parses an object behind a prose preamble', () => {
    expect(parseSingleQuestion(`Sure! Here you go:\n${JSON.stringify(OBJ)}`)).toMatchObject(OBJ);
  });

  it('parses a wrapper object', () => {
    expect(parseSingleQuestion(JSON.stringify({ question: OBJ }))).toMatchObject(OBJ);
  });

  it('takes the first object when the model emits several', () => {
    const second = { question: 'Another?', quote: 'Another passage.' };
    expect(parseSingleQuestion(JSON.stringify([OBJ, second]))).toMatchObject(OBJ);
  });

  it('returns undefined for prose', () => {
    expect(parseSingleQuestion('I cannot produce JSON right now.')).toBeUndefined();
  });

  it('returns undefined for empty output', () => {
    expect(parseSingleQuestion('')).toBeUndefined();
  });

  it('returns undefined when the object lacks a quote', () => {
    expect(parseSingleQuestion(JSON.stringify({ question: 'No quote here?' }))).toBeUndefined();
  });

  it('recovers the object from output truncated mid-string', () => {
    // The 0.1.5 failure shape: a valid opening, cut before the closing brace.
    const truncated = '{"question": "What tests run?", "quote": "Domain and MX record verific';
    expect(parseSingleQuestion(truncated)).toBeUndefined();
  });
});

describe('singleQuestionPrompt', () => {
  it('carries the marker, the chunk, the source URL, and the category', () => {
    const p = singleQuestionPrompt('Rate limits are 120 rpm.', 'https://e.com/limits', 'edge-case');
    expect(p).toContain(SINGLE_QUESTION_MARKER);
    expect(p).toContain('Rate limits are 120 rpm.');
    expect(p).toContain('https://e.com/limits');
    expect(p).toContain('edge-case');
  });

  it('asks for exactly one question and a single JSON object', () => {
    const p = singleQuestionPrompt('text', 'https://e.com/a', 'direct');
    expect(p).toMatch(/exactly ONE question/);
    expect(p).toContain('first character must be "{"');
  });

  it('instructs the model to name the product when known', () => {
    const p = singleQuestionPrompt('text', 'https://e.com/a', 'direct', 'Stripe');
    expect(p).toContain('Stripe');
  });

  it('omits the naming rule when the product is unknown', () => {
    const p = singleQuestionPrompt('text', 'https://e.com/a', 'direct');
    expect(p).not.toMatch(/Name the product explicitly/);
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run packages/core/test/derive-single.test.ts`
Expected: FAIL — `parseSingleQuestion is not a function`, `singleQuestionPrompt is not a function`.

- [ ] **Step 3: Add `singleQuestionPrompt` to `prompts.ts`**

Add below the existing `CATEGORY_RULES` const (keep `CATEGORY_RULES` — it is reused here):

```typescript
export const SINGLE_QUESTION_MARKER =
  'You are generating one realistic developer question';

/** One category's rule line, pulled out of the shared block. */
function categoryRule(category: QuestionCategory): string {
  const line = CATEGORY_RULES.split('\n').find((l) => l.startsWith(`- "${category}"`));
  return line ?? `- "${category}"`;
}

/**
 * Derivation prompt for a single chunk (replaces the batch `questionPrompt`).
 * One question per call keeps the output ~100 tokens instead of ~1000, so a
 * small model's output cap can no longer discard a whole question set; and a
 * chunk that fails costs one question rather than the run.
 *
 * The category is assigned by the caller (round-robin) rather than left to the
 * model, because independent per-chunk calls cannot see a global distribution
 * the way the old "use a MIX across the set" instruction assumed. The model is
 * still asked to echo it back so disagreement is countable.
 */
export const singleQuestionPrompt = (
  chunkText: string,
  sourceUrl: string,
  category: QuestionCategory,
  productName?: string,
) => `${SINGLE_QUESTION_MARKER} about a product, based only on an excerpt from its documentation.

DOCUMENTATION EXCERPT (source: ${sourceUrl}):
${chunkText}

Rules:
- Generate exactly ONE question, answerable from the excerpt above alone.
- It must read like something a real developer would ask an AI assistant BEFORE reading the docs (auth, limits, config, "does it support X", pricing tiers, defaults).${
  productName
    ? `\n- Name the product explicitly — write "${productName}", never "the API", "the platform", "the dashboard", or "the service". The question must make sense to someone who was not shown these docs.`
    : ''
}
- "quote" must be a verbatim passage (1-3 sentences) copied from the excerpt above that contains the answer (or, for an "edge-case" question the excerpt doesn't resolve, the closest relevant passage). Copy it exactly — do not paraphrase.
- The question must be of category "${category}":
${categoryRule(category)}
- Echo the category back in the "category" field exactly as given.

OUTPUT FORMAT (critical): Respond with ONLY a JSON object — no prose, no explanation, no markdown code fences. Your first character must be "{" and your last character must be "}". Use exactly these keys:
{"question": "...", "quote": "...", "category": "${category}"}`;
```

- [ ] **Step 4: Add `parseSingleQuestion` to `derive.ts`**

The old batch `deriveQuestions` is still live in this task, so do **not** redefine the existing `isUsable` — a second declaration of that name is a build error. Add a separate guard.

First, make `chunkIndex` optional on the existing `RawQuestion` (a single-question reply has no chunk index, and Task 5 deletes the field entirely):

```typescript
export interface RawQuestion {
  question: string;
  chunkIndex?: number;
  quote: string;
  category?: string;
}
```

`strict: true` is on and `chunkIndex` is now `number | undefined`, so the one existing usage in the old `deriveQuestions` body no longer type-checks. Change:

```typescript
    const claimed = chunks[q.chunkIndex];
```

to:

```typescript
    const claimed = q.chunkIndex === undefined ? undefined : chunks[q.chunkIndex];
```

Now add the parser and its own guard:

```typescript
/** Stricter than the batch `isUsable`: both fields must be present strings. */
const isSingleUsable = (o: unknown): o is RawQuestion =>
  !!o &&
  typeof o === 'object' &&
  typeof (o as RawQuestion).question === 'string' &&
  typeof (o as RawQuestion).quote === 'string';

/**
 * Parse a single-question reply, tolerating the envelopes small models produce:
 * a bare object, a one-element array, a `{question: {...}}` wrapper, fences, and
 * prose preambles. Returns the first usable item, or undefined when nothing
 * recoverable is present (including output truncated before a closing brace).
 */
export function parseSingleQuestion(output: string): RawQuestion | undefined {
  const candidates: unknown[] = [];
  try {
    const parsed = extractJson<unknown>(output);
    if (Array.isArray(parsed)) candidates.push(...parsed);
    else if (parsed && typeof parsed === 'object') {
      candidates.push(parsed, ...Object.values(parsed as Record<string, unknown>));
    }
  } catch {
    // Not a single parseable JSON value — fall through to the salvage path.
  }
  candidates.push(...extractJsonObjects<RawQuestion>(output));
  return candidates.find(isSingleUsable);
}
```

Leave `usableCount`, `coerceToArray`, `parseQuestionItems`, and `isUsable` in place — the old `deriveQuestions` still calls them. Task 5 deletes them along with their last caller.

Note why the truncation test expects `undefined`: `extractJsonObjects` finds objects via `balancedSlice`, which needs a matching closing brace. A reply cut mid-string has none, so nothing is recovered. This is exactly what happened in 0.1.5 — the two *complete* objects before the cut were salvaged and the truncated third was dropped, which is why the run looked like a success.

- [ ] **Step 5: Run tests to verify they pass**

Run: `npx vitest run packages/core/test/derive-single.test.ts`
Expected: PASS, 14 tests.

- [ ] **Step 6: Run the full suite and build**

Run: `npm test && npm run build`
Expected: PASS, exit 0.

- [ ] **Step 7: Commit**

```bash
git add packages/core/src/pipeline packages/core/test/derive-single.test.ts
git commit -m "feat(core): add singleQuestionPrompt and parseSingleQuestion

One-chunk-one-question prompt plus a parser that tolerates bare objects,
one-element arrays, wrappers, fences, and prose preambles. Not yet wired
in - the derivation loop swaps to it next."
```

---

### Task 5: Replace batch derivation with a per-chunk loop

The atomic swap. Cannot be split further: the old batch call and the new loop cannot both own `deriveQuestions`.

**Files:**
- Modify: `packages/core/src/pipeline/questions/derive.ts` (rewrite `deriveQuestions`)
- Modify: `packages/core/src/pipeline/prompts.ts` (remove `questionPrompt`, `QUESTION_PROMPT_MARKER`)
- Modify: `packages/core/src/index.ts:19` (export swap)
- Modify: `packages/core/src/llm/mock.ts`
- Modify: `packages/core/test/questions.test.ts`
- Modify: `packages/core/test/prompt-robustness.test.ts`

**Interfaces:**
- Consumes: `planChunkBudget`, `parseSingleQuestion`, `RawQuestion` (Tasks 3-4); `singleQuestionPrompt`, `SINGLE_QUESTION_MARKER` (Task 4); `CompletionResult` (Task 1).
- Produces: `export type ChunkOutcome = 'ok' | 'empty' | 'unparseable' | 'truncated' | 'quote-too-short' | 'quote-not-in-chunk' | 'near-duplicate'` from `derive.ts`. Task 8 aggregates these into warnings.

- [ ] **Step 1: Write the failing tests**

Add to `packages/core/test/derive-single.test.ts`:

```typescript
import { deriveQuestions } from '../src/pipeline/questions/derive.js';
import type { LlmClient } from '../src/llm/client.js';
import type { IngestedPage } from '../src/types.js';

const page = (url: string, text: string): IngestedPage => ({ url, text });
const sentence = (tag: string, i: number) =>
  `${tag}alpha${i} ${tag}bravo${i} ${tag}charlie${i} ${tag}delta${i} ${tag}echo${i} ${tag}foxtrot${i} covers ${tag}golf${i} ${tag}hotel${i} clearly.`;
const prose = (tag: string, n: number) =>
  Array.from({ length: n }, (_, i) => sentence(tag, i)).join(' ');

/** Answers each per-chunk call with a question quoting that chunk's own text. */
function perChunkClient(onPrompt?: (p: string) => void): LlmClient {
  return {
    model: 'stub',
    complete: async ({ prompt }) => {
      onPrompt?.(prompt);
      const excerpt = prompt.match(/DOCUMENTATION EXCERPT \(source: [^)]+\):\n([\s\S]*?)\n\nRules:/);
      const body = excerpt?.[1] ?? '';
      const quote = body.trim().split(/(?<=\.)\s+/).slice(0, 2).join(' ');
      const category = prompt.match(/category "([a-z-]+)"/)?.[1] ?? 'direct';
      return {
        text: JSON.stringify({ question: `What about ${quote.slice(0, 30)}?`, quote, category }),
        finishReason: 'stop',
      };
    },
  };
}

describe('deriveQuestions makes one call per chunk', () => {
  const pages = [page('https://e.com/a', prose('aay', 60)), page('https://e.com/b', prose('bee', 60))];

  it('issues a separate call per chunk, each carrying exactly one chunk', async () => {
    const prompts: string[] = [];
    await deriveQuestions(perChunkClient((p) => prompts.push(p)), pages, 4, []);
    expect(prompts.length).toBeGreaterThanOrEqual(4);
    for (const p of prompts) {
      expect(p).toContain(SINGLE_QUESTION_MARKER);
      expect(p).not.toContain('### CHUNK'); // the batch prompt shape is gone
    }
  });

  it('stops calling once the question target is met', async () => {
    let calls = 0;
    const client = perChunkClient(() => { calls++; });
    const questions = await deriveQuestions(client, pages, 3, []);
    expect(questions).toHaveLength(3);
    expect(calls).toBe(3); // no wasted calls past the target
  });

  it('keeps going when one chunk fails, instead of losing the run', async () => {
    let n = 0;
    const flaky: LlmClient = {
      model: 'flaky',
      complete: async (params) => {
        n++;
        // Both attempts for the first chunk fail, so that chunk is genuinely
        // lost — n <= 2 covers the initial call and its corrective retry.
        if (n <= 2) return { text: 'I cannot produce JSON.', finishReason: 'stop' };
        return perChunkClient().complete(params);
      },
    };
    const questions = await deriveQuestions(flaky, pages, 3, []);
    expect(questions).toHaveLength(3); // 5 chunks available, one lost
  });

  it('drops a question whose quote is not in the chunk it was derived from', async () => {
    const liar: LlmClient = {
      model: 'liar',
      complete: async () => ({
        text: JSON.stringify({
          question: 'What is invented?',
          quote: 'This sentence appears in none of the supplied documentation chunks at all.',
          category: 'direct',
        }),
        finishReason: 'stop',
      }),
    };
    const questions = await deriveQuestions(liar, pages, 3, []);
    expect(questions).toHaveLength(0);
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run packages/core/test/derive-single.test.ts -t "one call per chunk"`
Expected: FAIL — the batch prompt is still used, so `p).toContain(SINGLE_QUESTION_MARKER)` fails.

- [ ] **Step 3: Rewrite `deriveQuestions`**

Replace the entire `deriveQuestions` function in `derive.ts`. Delete the now-dead `parseQuestionItems`, `coerceToArray`, `usableCount`, `sampleKeys`, `normalizeCategory`, and `CATEGORY_SET`, plus the `estimateTokens` / `PROMPT_SAFE_FRACTION` / `questionPrompt` / `JSON_ONLY_RETRY` imports that no longer apply (keep `planCompletion` and add `JSON_ONLY_RETRY` back — it is still used for the per-chunk corrective):

```typescript
/** Why a chunk produced no question — aggregated into one warning by the caller. */
export type ChunkOutcome =
  | 'ok'
  | 'empty'
  | 'unparseable'
  | 'truncated'
  | 'quote-too-short'
  | 'quote-not-in-chunk'
  | 'near-duplicate';

/** Completion budget for one single-question reply — ~100 tokens of JSON. */
const SINGLE_QUESTION_MAX_TOKENS = 512;

interface ChunkResult {
  outcome: ChunkOutcome;
  question?: DerivedQuestion;
  /** The category the model echoed back, when it returned one. */
  returnedCategory?: string;
}

/**
 * Derive one question from one chunk. Two attempts: the plain prompt, then the
 * JSON-only corrective if the first reply was unparseable. A chunk that fails
 * costs one question, never the run — which is the whole point of moving off a
 * single batch call whose truncation discarded every question after the cut.
 */
async function deriveOne(
  client: LlmClient,
  chunk: Chunk,
  category: QuestionCategory,
  opts: ChunkingOptions,
  minQuoteChars: number,
): Promise<ChunkResult> {
  const prompt = singleQuestionPrompt(chunk.text, chunk.url, category, opts.productName);
  const { maxTokens } = planCompletion(prompt.length, SINGLE_QUESTION_MAX_TOKENS, opts.contextTokens);

  let truncated = false;
  for (let attempt = 0; attempt < 2; attempt++) {
    let result: CompletionResult;
    try {
      result = await client.complete({
        prompt: attempt === 0 ? prompt : prompt + JSON_ONLY_RETRY,
        maxTokens,
        temperature: opts.temperature ?? 0, // deterministic extraction (D11)
        seed: opts.seed,
      });
    } catch {
      return { outcome: 'unparseable' };
    }
    if (result.finishReason === 'length') truncated = true;
    const raw = parseSingleQuestion(result.text);
    if (!raw) {
      if (attempt === 0) continue; // one corrective retry
      if (truncated) return { outcome: 'truncated' };
      return { outcome: result.text.trim().length === 0 ? 'empty' : 'unparseable' };
    }

    const quote = raw.quote.trim();
    if (quote.length < minQuoteChars) {
      return { outcome: 'quote-too-short', returnedCategory: raw.category };
    }
    // The quote must actually come from the chunk we sent. Previously this was
    // attribution (find whichever chunk contains it, because models misnumber);
    // with one chunk per call it is validation — a quote that isn't here was
    // invented, and there is no ground truth to judge against.
    if (!normalize(chunk.text).includes(normalize(quote))) {
      return { outcome: 'quote-not-in-chunk', returnedCategory: raw.category };
    }

    return {
      outcome: 'ok',
      returnedCategory: raw.category,
      question: {
        // Ensure the question names the product so the cold condition isn't
        // handicapped by an under-specified "the API"/"the platform" (D12).
        question: qualifyQuestion(raw.question.trim(), opts.productName),
        sourceUrl: chunk.url,
        sourcePassage: quote.slice(0, 1200),
        sourceContext: chunk.text,
        category,
      },
    };
  }
  return { outcome: truncated ? 'truncated' : 'unparseable' };
}

/**
 * Derive realistic developer questions from the ingested pages — one LLM call
 * per chunk, stopping once `maxQuestions` is reached. Each question carries the
 * verbatim source passage (display + key ground truth), the full chunk it came
 * from (judge context), and the source URL.
 */
export async function deriveQuestions(
  client: LlmClient,
  pages: IngestedPage[],
  maxQuestions: number,
  warnings: string[],
  opts: ChunkingOptions = {},
  audit?: EvalAudit,
): Promise<DerivedQuestion[]> {
  const minQuoteChars = opts.minQuoteChars ?? DEFAULTS.minQuoteChars;

  const budget = planChunkBudget(maxQuestions, pages.length, opts);
  warnings.push(...budget.warnings);
  const chunks = chunkPages(pages, {
    ...opts,
    maxChunks: budget.maxChunks,
    maxChunksPerPage: budget.maxChunksPerPage,
  });
  if (audit) audit.chunks = chunks.map((c) => ({ url: c.url, text: c.text }));
  if (chunks.length === 0) return [];

  const questions: DerivedQuestion[] = [];
  const seen = new Set<string>();

  for (const [i, chunk] of chunks.entries()) {
    if (questions.length >= maxQuestions) break;
    // Categories are assigned round-robin rather than requested as a set:
    // independent per-chunk calls cannot observe a global distribution the way
    // the old "use a MIX across the set" instruction assumed.
    const category = QUESTION_CATEGORIES[i % QUESTION_CATEGORIES.length];
    const result = await deriveOne(client, chunk, category, opts, minQuoteChars);
    if (result.outcome !== 'ok' || !result.question) continue;

    const key = normalize(result.question.question);
    if (seen.has(key)) continue;
    seen.add(key);
    questions.push(result.question);
  }

  if (questions.length === 0) {
    warnings.push(
      `Question derivation failed: no usable question came back from any of the ` +
        `${chunks.length} chunk(s).`,
    );
  }
  return questions;
}
```

Add the imports this needs at the top of `derive.ts`:

```typescript
import type { CompletionResult, LlmClient } from '../../llm/client.js';
import { extractJson, extractJsonObjects } from '../../llm/client.js';
import { JSON_ONLY_RETRY, singleQuestionPrompt } from '../prompts.js';
import { planCompletion } from '../budget.js';
```

Dedup, shortfall accounting, category verification, and the audit trail are added in Tasks 6-8; this task ships the mechanism.

- [ ] **Step 4: Remove the batch prompt**

In `packages/core/src/pipeline/prompts.ts`, delete `QUESTION_PROMPT_MARKER` and the entire `questionPrompt` export. Keep `CATEGORY_RULES` (used by `categoryRule`).

In `packages/core/src/index.ts:19`, change the export `questionPrompt,` to `singleQuestionPrompt,`.

- [ ] **Step 5: Update the mock client**

In `packages/core/src/llm/mock.ts`, change the marker import on line 2 to `SINGLE_QUESTION_MARKER`, update the routing check in `route()` from `prompt.includes(QUESTION_PROMPT_MARKER)` to `prompt.includes(SINGLE_QUESTION_MARKER)`, and replace `generateQuestions` with a single-question generator:

```typescript
  /** One question per call, quoting the chunk it was given. */
  private generateQuestion(prompt: string): string {
    const body =
      prompt.match(/DOCUMENTATION EXCERPT \(source: [^)]+\):\n([\s\S]*?)\n\nRules:/)?.[1] ?? '';
    const quote = body.trim().split('\n').filter(Boolean).slice(0, 2).join(' ').slice(0, 240);
    const topic = quote.split(/\s+/).slice(0, 5).join(' ');
    // Echo back the category the prompt asked for, the way a compliant model does.
    const category = (prompt.match(/category "([a-z-]+)"/)?.[1] ?? 'direct') as QuestionCategory;
    return JSON.stringify({
      question: `What does the documentation say about "${topic}"?`,
      quote,
      category,
    });
  }
```

Update the call in `route()` from `this.generateQuestions(prompt)` to `this.generateQuestion(prompt)`. The `QUESTION_CATEGORIES` import becomes unused — remove it, keeping `QuestionCategory`.

- [ ] **Step 6: Update the two affected test files**

In `packages/core/test/questions.test.ts`, every test under `describe('deriveQuestions', …)` assumes a batch array reply. Take each one explicitly — do not leave any to judgement:

| Line | Test | Disposition |
|---|---|---|
| 20-107 | `describe('chunkPages', …)` — all 8 | **Keep unchanged.** Chunking is untouched. |
| 109-154 | `qualifyQuestion`, `productNameFromTitle`, `productNameFromHost` | **Keep unchanged.** |
| 156 | `describe('questionPrompt asks for a category mix …')` | **Delete.** Replaced by `derive-single.test.ts`'s `singleQuestionPrompt` block. |
| 165 | `describe('questionPrompt names the product (D12)')` | **Delete.** Same. |
| 184 | `corrects the source attribution when the quote comes from a different chunk` | **Delete.** With one chunk per call there is no cross-chunk attribution; `derive-single.test.ts`'s `quote-not-in-chunk` test covers the replacement. |
| 201 | `drops questions whose quote is too thin to judge against` | **Port.** `stubClient(JSON.stringify({ question: 'What about auth?', quote: 'Auth' }))`, expect `toHaveLength(0)`. Drop the `w.includes('too short')` assertion — Task 8 replaces it with the aggregated tally. |
| 219 | `honors a custom minQuoteChars threshold` | **Port.** Single object `{ question: 'What about auth?', quote: 'Authentication details.' }`. The quote must appear verbatim in a chunk for the containment check — the auth fixture page already starts with that sentence. |
| 228 | `dedupes questions with identical text` | **Port.** Same single object returned for every call; expect `toHaveLength(1)`. Drop the `w.includes('duplicate')` assertion: at this task there is **no** dedup warning at all (Task 8 adds the tally, and it only matches by the accident that `"near-duplicate"` contains `"duplicate"`). Task 7 covers dedup directly. |
| 243 | `explains a silent zero-question result when items use the wrong field names` | **Delete.** `sampleKeys` and the "parsed N, kept 0" diagnostic go with the batch path; `parseSingleQuestion` returning `undefined` for wrong keys is covered in `derive-single.test.ts`. |
| 263 | `recovers questions wrapped in an object ({ questions: [...] })` | **Delete.** Covered by `derive-single.test.ts`'s wrapper-object test. |
| 280 | `records raw LLM output and inputs into the audit sink` | **Delete.** Asserts `derivationRawOutputs` / `parsedItemCount` / `derivationPrompt`; Task 8 replaces all three with `derivationCalls` and its own audit test. |
| 300 | `captures raw output in the audit even when the model output is unparseable` | **Delete.** Same reason. |
| 315 | `salvages every question from a small-model concatenated-array reply` | **Delete.** Batch-array salvage has no meaning when each call returns one object. |
| 325 | `recovers the complete questions from a truncated array (generation cut off)` | **Delete — and understand why.** This test *encoded the 0.1.5 bug as correct behavior*: recover the complete objects from a truncated array and carry on silently. That is exactly the silence this work removes. Its replacements are Task 4's `undefined`-on-truncation test, Task 8's `finish_reason=length` warning, and Task 10's regression. |
| 334 | `drops only the smart-quote-corrupted question, keeping the rest` | **Port to `derive-single.test.ts`** as a single-object case: a reply whose `question` value closes with `”` must still parse via `repairJsonDelimiters`. The repair path still matters for one object. |
| 347 | `still recovers a wrapper object without double-counting (regression)` | **Delete.** Double-counting is impossible when the parser returns at most one item. |
| 356 | `never requests the whole context window as the derivation completion (D9)` | **Port.** Capture `maxTokens` on the per-chunk call; assert it is ≤ `SINGLE_QUESTION_MAX_TOKENS` and well below `contextTokens`. |
| 370 | `trims chunks and warns when the prompt would overflow the window (D9)` | **Delete.** See the note below — the chunk-trimming loop is removed. |
| 386 | `shrinks the prompt and retries when the model returns empty output (D14)` | **Delete.** A single-chunk prompt cannot be shrunk further; `deriveOne`'s two-attempt retry replaces it. |
| 406 | `leaves the completion budget alone when no window is configured (D9)` | **Port.** Assert the per-chunk call requests `SINGLE_QUESTION_MAX_TOKENS` when `contextTokens` is unset. |
| 419 | `derives at deterministic temperature 0 by default, honoring an override (D11)` | **Port.** Assert on the per-chunk call's `temperature`. |
| 436 | `names the product in derived questions when given one (D12)` | **Port.** Single object; `qualifyQuestion` still runs in `deriveOne`. |
| 445 | `keeps a valid category tag from the model` | **Delete.** Categories are assigned by the pipeline now, not taken from the reply. Task 6 covers assignment. |
| 460 | `defaults to "direct" when the model omits or mis-tags category, and warns` | **Delete.** `normalizeCategory` and the all-`direct` warning are removed; Task 6's mismatch warning replaces them. |
| 484 | `does not warn about categories when the model tags a real mix` | **Delete.** Replaced by Task 6's "does not warn when the model complies". |
| 506 | `attaches the full chunk as judge context` | **Port.** `sourceContext` is still the whole chunk. |
| — | `derives the full requested count …` (added in Task 3) | **Keep unchanged.** |

Also change the `questionPrompt` import to `singleQuestionPrompt`, and update `stubClient` to return a `CompletionResult` if Task 1 has not already done so.

**Two D9/D14 behaviors are deliberately removed with the batch path.** Both existed only because one prompt had to hold every chunk:

- The `while` loop that drops trailing chunks until the prompt fits `PROMPT_SAFE_FRACTION` of the window, and its `dropped N chunk(s) to fit the …-token context window` warning. A ~700-token single-chunk prompt does not need trimming, and dropping chunks now costs questions for no reason.
- The `promptOverflow` warning from `planCompletion` at derivation start, for the same reason.

Delete both, along with the `estimateTokens` / `PROMPT_SAFE_FRACTION` imports. `planCompletion` stays — it still sizes each per-chunk call. The empirical replacement for both is the `finish_reason=length` warning from Task 8, which reports what actually happened rather than what was predicted.

**`run-eval.test.ts` needs no changes — verified, not assumed.** Every assertion in it was checked against this plan's behavior:

- `surfaces the underlying cause when question derivation fails` expects `/Question derivation failed/`. Task 5's zero-question warning starts with `Question derivation failed:`, and `index.ts` filters causes by `w.startsWith('Question derivation')`, so it is still included in the thrown message.
- `renders all three report formats` asserts `md).toContain('| Condition | Accuracy |')`. Task 9's wider header `| Condition | Accuracy | Graded | …` still contains that substring.
- `carries a non-direct category through derivation, scoring, and byCategory` passes more reliably than before: round-robin assignment guarantees a non-`direct` category at chunk index 1.
- `never labels grounding as llms.txt when the site has none` strips warnings before asserting, and neither the low-confidence note nor the new derivation warnings mention `llms.txt`.
- The hand-built `bare` report in `renderers stay backward-compatible …` already carries `config.maxQuestions`, so Task 9's `isLowConfidence` does not throw on it.

If any of these do fail, treat it as a signal that the implementation diverged from the plan, not that the test is stale.

In `packages/core/test/prompt-robustness.test.ts`:
- Change the `QUESTION_PROMPT_MARKER` import to `SINGLE_QUESTION_MARKER` and update `styledClient`'s `isQuestion` check.
- Change `QUESTION_OBJ` to drop `chunkIndex`, and `QUESTIONS_JSON` to a single object:

```typescript
const QUESTION_OBJ = {
  question: 'What is the default rate limit?',
  quote: 'The default rate limit is 120 requests per minute per project',
};
const QUESTIONS_JSON = JSON.stringify(QUESTION_OBJ);
```

- In `wrap()`, the `'wrapper'` case becomes `isQuestion ? JSON.stringify({ question: QUESTION_OBJ }) : json`.
- The derivation assertions still expect exactly one question: the same quote comes back for every chunk, only the limits-page chunk contains it verbatim, and dedup collapses the rest. Keep `expect(questions).toHaveLength(1)` and `expect(questions[0].sourceUrl).toBe('https://e.com/limits')`.

- [ ] **Step 7: Run the full suite**

Run: `npm test`
Expected: PASS.

- [ ] **Step 8: Verify the build**

Run: `npm run build`
Expected: exit 0.

- [ ] **Step 9: Commit**

```bash
git add packages/core/src packages/core/test
git commit -m "feat(core)!: derive one question per chunk, one call each

Batch derivation asked for every question in a single JSON array, so a
truncated completion discarded everything after the cut - and the salvage
parser's partial recovery read as success, because 'items.length > 0'
cannot tell partial from complete. One call per chunk drops the prompt
from ~2090 to ~700 tokens and the output need from ~1000 to ~100, and a
failed chunk now costs one question instead of the run.

BREAKING: questionPrompt is replaced by singleQuestionPrompt in the
0.x library surface. EvalReport is unchanged."
```

---

### Task 6: Verify the model honored the assigned category

Assigning categories round-robin risks the opposite of the old problem: labelling a question `semantic-stress` because the pipeline *asked* for it, when the model returned a plain direct question, fabricates diversity in `scores.*.byCategory`.

**Files:**
- Modify: `packages/core/src/pipeline/questions/derive.ts`
- Test: `packages/core/test/derive-single.test.ts`

**Interfaces:**
- Consumes: `ChunkResult.returnedCategory` from Task 5.
- Produces: no new exports; adds one warning string to the `warnings` array.

- [ ] **Step 1: Write the failing test**

Add to `packages/core/test/derive-single.test.ts`:

```typescript
describe('category assignment is verified, not assumed', () => {
  const pages = [page('https://e.com/a', prose('aay', 60)), page('https://e.com/b', prose('bee', 60))];

  it('assigns categories round-robin across chunks', async () => {
    const questions = await deriveQuestions(perChunkClient(), pages, 4, []);
    expect(questions.map((q) => q.category)).toEqual([
      'direct',
      'semantic-stress',
      'ambiguous',
      'edge-case',
    ]);
  });

  it('warns when the model ignores the requested category on most chunks', async () => {
    // Always echoes "direct", whatever was asked for.
    const stubborn: LlmClient = {
      model: 'stubborn',
      complete: async ({ prompt }) => {
        const body =
          prompt.match(/DOCUMENTATION EXCERPT \(source: [^)]+\):\n([\s\S]*?)\n\nRules:/)?.[1] ?? '';
        const quote = body.trim().split(/(?<=\.)\s+/).slice(0, 2).join(' ');
        return {
          text: JSON.stringify({ question: `Q about ${quote.slice(0, 20)}?`, quote, category: 'direct' }),
          finishReason: 'stop',
        };
      },
    };
    const warnings: string[] = [];
    await deriveQuestions(stubborn, pages, 4, warnings);
    const w = warnings.find((x) => x.includes('different category than requested'));
    expect(w).toBeDefined();
    expect(w).toContain('byCategory reflects requested categories');
  });

  it('does not warn when the model complies', async () => {
    const warnings: string[] = [];
    await deriveQuestions(perChunkClient(), pages, 4, warnings);
    expect(warnings.some((x) => x.includes('different category than requested'))).toBe(false);
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run packages/core/test/derive-single.test.ts -t "category assignment"`
Expected: FAIL on the warning test — no such warning exists yet.

- [ ] **Step 3: Count disagreement and warn**

In `deriveQuestions`, add two counters before the loop:

```typescript
  let categoryReplies = 0;
  let categoryMismatches = 0;
```

Inside the loop, immediately after the `deriveOne` call and before the `outcome !== 'ok'` guard:

```typescript
    // Denominator is chunks that returned a parseable question — a chunk that
    // failed outright says nothing about category compliance.
    if (result.returnedCategory !== undefined) {
      categoryReplies++;
      if (result.returnedCategory.toLowerCase().trim() !== category) categoryMismatches++;
    }
```

After the loop, before the `questions.length === 0` check:

```typescript
  // The stored label is the category the pipeline *requested*. That is honest
  // only while the model actually complies; when it doesn't, byCategory shows a
  // difficulty mix the questions don't have. Say so rather than let it pass.
  if (categoryReplies > 0 && categoryMismatches > categoryReplies / 2) {
    warnings.push(
      `The question model returned a different category than requested on ` +
        `${categoryMismatches} of ${categoryReplies} chunk(s); byCategory reflects requested ` +
        `categories and may overstate question difficulty. Try a stronger --question-model.`,
    );
  }
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run packages/core/test/derive-single.test.ts`
Expected: PASS.

- [ ] **Step 5: Run the full suite**

Run: `npm test`
Expected: PASS. The two `questions.test.ts` tests asserting the old all-`direct` warning (`/ignored the "category" field/`, lines 460 and 484) were already deleted in Task 5's disposition table; nothing in `run-eval.test.ts` asserts it. If that regex still appears anywhere, Task 5 was applied incompletely — `grep -rn 'ignored the "category" field' packages` must return nothing.

- [ ] **Step 6: Commit**

```bash
git add packages/core/src/pipeline/questions/derive.ts packages/core/test
git commit -m "feat(core): verify the question model honored the assigned category

Categories are now assigned round-robin per chunk, since independent
calls cannot see a global distribution. That makes the stored label a
request, not an observation - so count how often the model echoes back
something else and warn when it disagrees on most chunks."
```

---

### Task 7: Catch near-duplicate questions

`seen` is exact-match on normalized text. Independent calls over boilerplate-heavy pages produce questions that are near-identical but not textually identical.

**Files:**
- Modify: `packages/core/src/pipeline/questions/derive.ts`
- Test: `packages/core/test/derive-single.test.ts`

**Interfaces:**
- Consumes: `jaccard`, `wordSet` from `./chunking.js` (Task 2).
- Produces: `export const QUESTION_SIMILARITY_THRESHOLD = 0.8` from `derive.ts`.

- [ ] **Step 1: Write the failing test**

Add to `packages/core/test/derive-single.test.ts`:

```typescript
describe('near-duplicate questions are dropped', () => {
  const pages = [page('https://e.com/a', prose('aay', 60)), page('https://e.com/b', prose('bee', 60))];

  it('drops a question that only differs from a kept one by a word', async () => {
    let n = 0;
    const nearDup: LlmClient = {
      model: 'near-dup',
      complete: async ({ prompt }) => {
        const body =
          prompt.match(/DOCUMENTATION EXCERPT \(source: [^)]+\):\n([\s\S]*?)\n\nRules:/)?.[1] ?? '';
        const quote = body.trim().split(/(?<=\.)\s+/).slice(0, 2).join(' ');
        n++;
        // Same question every time apart from a trailing token.
        return {
          text: JSON.stringify({
            question: `How does authentication rotation configuration behave here exactly number ${n}?`,
            quote,
            category: 'direct',
          }),
          finishReason: 'stop',
        };
      },
    };
    const questions = await deriveQuestions(nearDup, pages, 4, []);
    expect(questions).toHaveLength(1);
  });

  it('keeps genuinely distinct questions', async () => {
    const questions = await deriveQuestions(perChunkClient(), pages, 4, []);
    expect(questions.length).toBeGreaterThan(1);
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run packages/core/test/derive-single.test.ts -t "near-duplicate"`
Expected: FAIL — 4 questions come back, because only exact matches are caught.

- [ ] **Step 3: Add fuzzy dedup**

Import the helpers in `derive.ts`:

```typescript
import { chunkPages, jaccard, normalize, wordSet, type Chunk, type ChunkingOptions } from './chunking.js';
```

Add the threshold next to `CHUNK_MARGIN`:

```typescript
/**
 * Content-word overlap above which two questions are the same question. Matches
 * the chunk-similarity threshold: independent per-chunk calls over shared
 * boilerplate produce near-identical questions that exact matching misses.
 */
export const QUESTION_SIMILARITY_THRESHOLD = 0.8;
```

In `deriveQuestions`, replace the `seen` Set with a parallel word-set list and swap the dedup check:

```typescript
  const seen = new Set<string>();
  const seenSets: Set<string>[] = [];
```

```typescript
    const key = normalize(result.question.question);
    const set = wordSet(result.question.question);
    if (seen.has(key) || seenSets.some((s) => jaccard(s, set) > QUESTION_SIMILARITY_THRESHOLD)) {
      continue;
    }
    seen.add(key);
    seenSets.push(set);
    questions.push(result.question);
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run packages/core/test/derive-single.test.ts`
Expected: PASS.

- [ ] **Step 5: Run the full suite**

Run: `npm test`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add packages/core/src/pipeline/questions/derive.ts packages/core/test
git commit -m "feat(core): drop near-duplicate questions, not just exact ones

Independent per-chunk calls over shared boilerplate produce questions
that differ by a token. Reuse the jaccard helper at the same 0.8
threshold used for chunk similarity."
```

---

### Task 8: Shortfall and truncation warnings, per-call audit

The 0.1.5 run derived 2 of 8 and said nothing. This is the task that makes silence impossible.

**Files:**
- Modify: `packages/core/src/pipeline/questions/derive.ts`
- Modify: `packages/core/src/types.ts:205-225` (audit fields)
- Test: `packages/core/test/derive-single.test.ts`

**Interfaces:**
- Consumes: `ChunkOutcome` (Task 5), `QUESTION_SIMILARITY_THRESHOLD` (Task 7).
- Produces: `export interface DerivationCall { chunkIndex: number; url: string; requestedCategory: QuestionCategory; prompt: string; rawOutput: string; finishReason?: string; outcome: ChunkOutcome }` in `types.ts`, and `EvalAudit.derivationCalls?: DerivationCall[]`.

- [ ] **Step 1: Write the failing tests**

Add to `packages/core/test/derive-single.test.ts`:

```typescript
describe('shortfall is reported, never silent', () => {
  const pages = [page('https://e.com/a', prose('aay', 60)), page('https://e.com/b', prose('bee', 60))];

  it('names the shortfall and the reasons behind it', async () => {
    const alwaysProse: LlmClient = {
      model: 'prose',
      complete: async () => ({ text: 'I cannot produce JSON.', finishReason: 'stop' }),
    };
    const warnings: string[] = [];
    const questions = await deriveQuestions(alwaysProse, pages, 6, warnings);
    expect(questions).toHaveLength(0);
    const w = warnings.find((x) => x.startsWith('Derived 0 of 6'));
    expect(w).toBeDefined();
    expect(w).toContain('unparseable');
  });

  it('warns specifically when the server cut the reply off', async () => {
    const cutOff: LlmClient = {
      model: 'cut-off',
      complete: async () => ({
        text: '{"question": "What tests run?", "quote": "Domain and MX record verific',
        finishReason: 'length',
      }),
    };
    const warnings: string[] = [];
    await deriveQuestions(cutOff, pages, 4, warnings);
    const w = warnings.find((x) => x.includes('finish_reason=length'));
    expect(w).toBeDefined();
    expect(w).toContain('--ctx');
  });

  it('says nothing about a shortfall when the target was met', async () => {
    const warnings: string[] = [];
    await deriveQuestions(perChunkClient(), pages, 3, warnings);
    expect(warnings.some((x) => x.startsWith('Derived '))).toBe(false);
  });

  it('records one audit entry per chunk call', async () => {
    const audit: EvalAudit = {};
    await deriveQuestions(perChunkClient(), pages, 3, [], {}, audit);
    expect(audit.derivationCalls).toBeDefined();
    expect(audit.derivationCalls!.length).toBe(3);
    expect(audit.derivationCalls![0]).toMatchObject({ chunkIndex: 0, outcome: 'ok' });
    expect(audit.derivationCalls![0].prompt).toContain(SINGLE_QUESTION_MARKER);
    expect(audit.derivationCalls![0].rawOutput.length).toBeGreaterThan(0);
  });
});
```

Add `import type { EvalAudit } from '../src/types.js';` to the file's imports.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run packages/core/test/derive-single.test.ts -t "shortfall"`
Expected: FAIL — no `Derived N of M` warning, no `derivationCalls`.

- [ ] **Step 3: Update the audit type**

In `packages/core/src/types.ts`, add above `EvalAudit`:

```typescript
/** One per-chunk derivation call, captured verbatim for inspection. */
export interface DerivationCall {
  chunkIndex: number;
  url: string;
  requestedCategory: QuestionCategory;
  prompt: string;
  /** Verbatim completion text, captured pre-parse. */
  rawOutput: string;
  /** Provider stop reason; "length" means the reply was cut off. */
  finishReason?: string;
  outcome:
    | 'ok'
    | 'empty'
    | 'unparseable'
    | 'truncated'
    | 'quote-too-short'
    | 'quote-not-in-chunk'
    | 'near-duplicate';
}
```

In `EvalAudit`, replace the `derivationPrompt`, `derivationRawOutputs`, and `parsedItemCount` fields with:

```typescript
  /** One entry per per-chunk derivation call, in order. */
  derivationCalls?: DerivationCall[];
```

- [ ] **Step 4: Return the raw output and prompt from `deriveOne`**

Widen `ChunkResult` so the caller can record what happened:

```typescript
interface ChunkResult {
  outcome: ChunkOutcome;
  question?: DerivedQuestion;
  returnedCategory?: string;
  /** The prompt actually sent (first attempt), for the audit trail. */
  prompt: string;
  /** Last completion text seen, verbatim. */
  rawOutput: string;
  finishReason?: string;
}
```

In `deriveOne`, track `let rawOutput = ''` and `let finishReason: string | undefined`, assign them from each `result` before parsing, and include `prompt`, `rawOutput`, `finishReason` in every `return`. The `catch` branch returns `{ outcome: 'unparseable', prompt, rawOutput, finishReason }`.

- [ ] **Step 5: Aggregate outcomes and warn**

In `deriveQuestions`, add before the loop:

```typescript
  const outcomes: ChunkOutcome[] = [];
  if (audit) audit.derivationCalls = [];
```

Inside the loop, after `deriveOne` returns, record the call and the outcome. Note `near-duplicate` is decided by the caller, not `deriveOne`, so record it after the dedup check:

```typescript
    const record = (outcome: ChunkOutcome) => {
      outcomes.push(outcome);
      audit?.derivationCalls?.push({
        chunkIndex: i,
        url: chunk.url,
        requestedCategory: category,
        prompt: result.prompt,
        rawOutput: result.rawOutput,
        finishReason: result.finishReason,
        outcome,
      });
    };
```

Call `record(result.outcome)` and `continue` on the non-`ok` path; call `record('near-duplicate')` and `continue` on the dedup path; call `record('ok')` when the question is kept.

After the loop, replace the `questions.length === 0` block with:

```typescript
  // A run that quietly derives 2 of 8 and reports a confident delta from n=2 is
  // worse than one that fails: the numbers look authoritative. Always say what
  // the count rests on.
  if (questions.length < maxQuestions) {
    const failed = outcomes.filter((o) => o !== 'ok');
    const tally = [...new Set(failed)]
      .map((o) => `${failed.filter((f) => f === o).length} ${o}`)
      .join(', ');
    warnings.push(
      `Derived ${questions.length} of ${maxQuestions} requested questions from ` +
        `${chunks.length} chunk(s).` +
        (failed.length ? ` ${failed.length} chunk(s) yielded nothing: ${tally}.` : ''),
    );
  }

  // finish_reason=length is the only available signal that --ctx disagrees with
  // the endpoint's real window, since --ctx is never sent to the server.
  const cutOff = outcomes.filter((o) => o === 'truncated').length;
  if (cutOff > 0) {
    warnings.push(
      `${cutOff} question-model reply/replies were cut off by the server's output limit ` +
        `(finish_reason=length). Your --ctx setting may exceed the endpoint's actual context ` +
        `window (Ollama's num_ctx defaults to 4096 and counts the prompt). Lower --chunk-size ` +
        `or raise the server's context window.`,
    );
  }

  if (questions.length === 0) {
    warnings.push(
      `Question derivation failed: no usable question came back from any of the ` +
        `${chunks.length} chunk(s).`,
    );
  }
```

- [ ] **Step 6: Update the CLI's audit consumer**

`packages/cli/src/cli.ts:238` writes `questions-audit.json` from the `EvalAudit` object wholesale, so no change is needed there. Confirm with:

Run: `grep -n "derivationPrompt\|derivationRawOutputs\|parsedItemCount" -r packages apps`
Expected: no matches outside the spec document. Fix any that appear.

- [ ] **Step 7: Run tests to verify they pass**

Run: `npx vitest run packages/core/test/derive-single.test.ts`
Expected: PASS.

- [ ] **Step 8: Run the full suite and build**

Run: `npm test && npm run build`
Expected: PASS, exit 0.

- [ ] **Step 9: Commit**

```bash
git add packages/core/src packages/core/test
git commit -m "feat(core): report derivation shortfalls and truncated replies

A run that derived 2 of 8 questions said nothing and reported a
confident +50% delta from n=2. Aggregate per-chunk outcomes into one
shortfall warning, warn specifically on finish_reason=length, and record
one audit entry per chunk call instead of a single batch prompt."
```

---

### Task 9: Mark low-confidence scores in all three renderers

**Files:**
- Modify: `packages/core/src/report/badge.ts`
- Modify: `packages/core/src/report/markdown.ts:24-33`
- Modify: `packages/core/src/report/html.ts:157-166` and the `<style>` block
- Test: `packages/core/test/low-confidence.test.ts` (create)

**Interfaces:**
- Consumes: `EvalReport` (unchanged — `config.maxQuestions` and `scores.*.graded` are already present, so **no schema change**).
- Produces: `export const LOW_CONFIDENCE_GRADED = 5` and `export function isLowConfidence(report: EvalReport): boolean` from `packages/core/src/report/badge.ts`.

- [ ] **Step 1: Write the failing tests**

Create `packages/core/test/low-confidence.test.ts`:

```typescript
import { describe, expect, it } from 'vitest';
import { renderBadge, isLowConfidence, LOW_CONFIDENCE_GRADED } from '../src/report/badge.js';
import { renderMarkdown } from '../src/report/markdown.js';
import { renderHtml } from '../src/report/html.js';
import type { EvalReport } from '../src/types.js';

const score = (graded: number) => ({
  accuracy: 1,
  correct: graded,
  partial: 0,
  incorrect: 0,
  hallucinations: 0,
  graded,
  unanswerable: 0,
});

const report = (graded: number, requested: number): EvalReport => ({
  schemaVersion: 1,
  site: { url: 'https://e.com', title: 'Example' },
  generatedAt: '2026-07-26T00:00:00.000Z',
  target: { model: 'test-model' },
  groundingSource: 'llms-full.txt',
  groundingMode: 'full-context',
  scores: { cold: score(graded), grounded: score(graded), delta: 0.5 },
  questions: [],
  warnings: [],
  config: { maxQuestions: requested, maxPages: 5, questionModel: 'q', judgeModel: 'j' },
});

describe('isLowConfidence', () => {
  it('is true below the threshold', () => {
    expect(isLowConfidence(report(LOW_CONFIDENCE_GRADED - 1, 8))).toBe(true);
  });

  it('is false at the threshold', () => {
    expect(isLowConfidence(report(LOW_CONFIDENCE_GRADED, 8))).toBe(false);
  });

  it('uses the weaker condition — a delta is only as good as its weaker side', () => {
    const r = report(10, 10);
    r.scores.cold = score(2);
    expect(isLowConfidence(r)).toBe(true);
  });
});

describe('renderMarkdown low-confidence note', () => {
  it('names the graded count and the requested count', () => {
    const md = renderMarkdown(report(2, 8));
    expect(md).toContain('Low confidence');
    expect(md).toContain('only 2 of 8 requested');
    expect(md).toContain('indicative, not measured');
  });

  it('shows a Graded column in the headline table', () => {
    expect(renderMarkdown(report(2, 8))).toContain('| Condition | Accuracy | Graded |');
  });

  it('omits the note when enough questions were graded', () => {
    expect(renderMarkdown(report(8, 8))).not.toContain('Low confidence');
  });
});

describe('renderHtml low-confidence banner', () => {
  it('renders the banner below the threshold', () => {
    const html = renderHtml(report(2, 8));
    expect(html).toContain('lowconf');
    expect(html).toContain('only 2 of 8 requested');
  });

  it('omits the banner above the threshold', () => {
    expect(renderHtml(report(8, 8))).not.toContain('lowconf');
  });
});

describe('renderBadge low-confidence suffix', () => {
  it('suffixes the value with ? below the threshold', () => {
    expect(renderBadge(report(2, 8))).toContain('100%?');
  });

  it('leaves the value clean above the threshold', () => {
    const svg = renderBadge(report(8, 8));
    expect(svg).toContain('100%');
    expect(svg).not.toContain('100%?');
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run packages/core/test/low-confidence.test.ts`
Expected: FAIL — `isLowConfidence is not a function`.

- [ ] **Step 3: Add the shared threshold to `badge.ts`**

Add below `formatPct`:

```typescript
/**
 * Minimum graded questions before a score reads as measured rather than
 * indicative. One shared const so the markdown, HTML, and badge renderers
 * cannot drift apart on what counts as low confidence.
 */
export const LOW_CONFIDENCE_GRADED = 5;

/**
 * True when either condition graded too few questions. The weaker side governs:
 * a grounding delta is only as trustworthy as the thinner of the two samples it
 * subtracts.
 */
export function isLowConfidence(report: EvalReport): boolean {
  return (
    Math.min(report.scores.cold.graded, report.scores.grounded.graded) < LOW_CONFIDENCE_GRADED
  );
}
```

In `renderBadge`, append the suffix:

```typescript
  const value = formatPct(score) + (isLowConfidence(report) ? '?' : '');
```

- [ ] **Step 4: Add the markdown note and Graded column**

In `packages/core/src/report/markdown.ts`, change the import on line 2:

```typescript
import { formatPct, isLowConfidence } from './badge.js';
```

Replace the headline table block (lines 24-30) with a version carrying `Graded`:

```typescript
  lines.push('| Condition | Accuracy | Graded | Correct | Partial | Incorrect | Hallucinations |');
  lines.push('|---|---|---|---|---|---|---|');
  lines.push(
    `| Cold (no context) | **${formatPct(cold.accuracy)}** | ${cold.graded} | ${cold.correct} | ${cold.partial} | ${cold.incorrect} | ${cold.hallucinations} |`,
  );
  lines.push(
    `| Grounded (${report.groundingSource}) | **${formatPct(grounded.accuracy)}** | ${grounded.graded} | ${grounded.correct} | ${grounded.partial} | ${grounded.incorrect} | ${grounded.hallucinations} |`,
  );
```

Note the test asserts `'| Condition | Accuracy | Graded |'` as a substring, which this header satisfies.

Immediately after the `**Grounding delta: ...**` push, add:

```typescript
  if (isLowConfidence(report)) {
    const graded = Math.min(cold.graded, grounded.graded);
    lines.push(
      `> **Low confidence:** only ${graded} of ${report.config.maxQuestions} requested questions ` +
        `were graded. Treat the ${signed(delta)} delta as indicative, not measured.`,
    );
    lines.push('');
  }
```

- [ ] **Step 5: Add the HTML banner**

In `packages/core/src/report/html.ts`, change the import on line 2:

```typescript
import { formatPct, isLowConfidence } from './badge.js';
```

Add the banner builder next to `mockNote`:

```typescript
  const lowConfNote = isLowConfidence(report)
    ? `<div class="lowconf"><strong>Low confidence.</strong> Only ${Math.min(cold.graded, grounded.graded)} of ${report.config.maxQuestions} requested questions were graded. Treat the ${deltaSigned} delta as indicative, not measured.</div>`
    : '';
```

Insert `${lowConfNote}` immediately after the closing `</div>` of the `<div class="scores">` block (line 166), so it sits with the numbers rather than in the warnings list at the bottom:

```html
  </div>

  ${lowConfNote}

  ${categoryTable}
```

Add the CSS beside the `.tag` rules in the `<style>` block:

```css
  .lowconf { background:rgba(210,153,34,.12); border:1px solid var(--warn); border-radius:8px;
             padding:12px 14px; margin-top:14px; font-size:14px; color:var(--text); }
```

- [ ] **Step 6: Run tests to verify they pass**

Run: `npx vitest run packages/core/test/low-confidence.test.ts`
Expected: PASS, 10 tests.

- [ ] **Step 7: Run the full suite**

Run: `npm test`
Expected: PASS. Existing renderer snapshot-style assertions on the headline table header will need the new `Graded` column — update them to match.

- [ ] **Step 8: Commit**

```bash
git add packages/core/src/report packages/core/test/low-confidence.test.ts
git commit -m "feat(report): mark scores computed from too few graded questions

A run reported 50% cold / 100% grounded / +50% delta from n=2 with no
caveat anywhere. Add a shared LOW_CONFIDENCE_GRADED threshold, a Graded
column and note in the markdown summary, a banner in the HTML report,
and a '?' suffix on the badge. Scores are never suppressed - the reader
is told what they rest on. No EvalReport schema change."
```

---

### Task 10: End-to-end regression for the 0.1.5 failure

Reproduces the original failure through the whole pipeline and asserts it can no longer pass silently.

**Files:**
- Modify: `packages/core/src/llm/mock.ts` (add `mock:truncating`)
- Test: `packages/core/test/run-eval.test.ts`

**Interfaces:**
- Consumes: everything above.
- Produces: `mock:truncating` behavior on `MockClient`.

- [ ] **Step 1: Write the failing test**

Add to `packages/core/test/run-eval.test.ts`. This test calls `deriveQuestions` directly rather than `runEval`, so it needs no network stub and no `fixture-site.ts` setup — the truncation behavior under test is entirely inside derivation:

```typescript
describe('truncated question-model replies degrade loudly (0.1.5 regression)', () => {
  it('completes the run, reports the shortfall, and names the truncation', async () => {
    const warnings: string[] = [];
    const questions = await deriveQuestions(
      new MockClient('truncating'),
      [page('https://e.com/a', prose('aay', 60)), page('https://e.com/b', prose('bee', 60))],
      8,
      warnings,
    );

    // The old behavior: salvage recovers a couple of items, run "succeeds".
    expect(questions.length).toBeLessThan(8);
    expect(warnings.some((w) => w.startsWith('Derived '))).toBe(true);
    expect(warnings.some((w) => w.includes('finish_reason=length'))).toBe(true);
  });
});
```

Import `deriveQuestions` from `'../src/pipeline/questions/index.js'`, `MockClient` from `'../src/llm/mock.js'`, and reuse the `page`/`prose`/`sentence` helpers (copy them in — `run-eval.test.ts` may not have them).

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run packages/core/test/run-eval.test.ts -t "0.1.5 regression"`
Expected: FAIL — `mock:truncating` isn't a known behavior, so the mock returns normal questions and no truncation warning appears.

- [ ] **Step 3: Add the `mock:truncating` behavior**

In `packages/core/src/llm/mock.ts`, `route()` currently special-cases `mock:bad-questions`. Add a sibling case, and make `complete()` report the matching finish reason:

```typescript
  async complete(params: CompleteParams): Promise<CompletionResult> {
    const text = this.route(params);
    const truncated =
      this.model === 'mock:truncating' && params.prompt.includes(SINGLE_QUESTION_MARKER);
    return { text, finishReason: truncated ? 'length' : 'stop' };
  }
```

In `route()`, beside the `bad-questions` case:

```typescript
      // "truncating" simulates a server that cuts the reply at its output cap —
      // the 0.1.5 failure, where a mid-string cut discarded the question set and
      // partial salvage still read as success.
      if (this.model === 'mock:truncating') {
        return this.generateQuestion(prompt).slice(0, 40);
      }
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run packages/core/test/run-eval.test.ts -t "0.1.5 regression"`
Expected: PASS.

- [ ] **Step 5: Run the full suite and build**

Run: `npm test && npm run build`
Expected: PASS, exit 0.

- [ ] **Step 6: Verify the real end-to-end path still works with zero API keys**

Run: `node packages/cli/bin/axo-eval.js run https://example.com --mock --out /tmp/axo-plan-check`
Expected: exit 0, report written. Then confirm the audit shape changed:

Run: `node -e "const a=require('/tmp/axo-plan-check/questions-audit.json'); console.log(Array.isArray(a.derivationCalls), a.derivationCalls.length)"`
Expected: `true` and a positive count.

- [ ] **Step 7: Commit**

```bash
git add packages/core/src/llm/mock.ts packages/core/test/run-eval.test.ts
git commit -m "test(core): lock down the 0.1.5 truncated-derivation failure

mock:truncating cuts the question reply mid-JSON with
finish_reason=length - the exact shape that yielded 2 of 8 questions and
a silent +50% delta. Asserts the run completes, the shortfall is
reported, and the truncation is named."
```

---

## Post-Implementation

- [ ] Run `npm test` and `npm run build` one final time from a clean tree.
- [ ] Bump the minor version (`questionPrompt` → `singleQuestionPrompt` is a breaking change to the 0.x library surface; `EvalReport` is unchanged).
- [ ] Re-run the original scenario against a local Ollama endpoint to confirm the fix in the real conditions that surfaced it:

```bash
node packages/cli/bin/axo-eval.js run https://listdefender.com/ \
  --base-url http://localhost:11434/v1 \
  --target gemma-gpu --judge gemma-gpu --question-model gemma-gpu \
  --questions 8 --pages 5 --preset local-small \
  --out ./axo-eval-report
```

Expect 8 derived questions, or a shortfall warning naming exactly which chunks failed and why. Either outcome is a pass; silence is not.

## Follow-Ups (separate specs, not this plan)

Both were confirmed during the investigation and are documented in the spec's "Out of scope" section:

1. **Per-role endpoint configuration** — `createClient(spec)` takes only a model string and `OpenAiCompatClient` reads the global `LLM_BASE_URL`/`LLM_API_KEY`, so roles cannot target different endpoints.
2. **Grounding window vs. judge excerpt asymmetry** — the target answers from a windowed slice of the full page while the judge sees only the chunk, so the target can be right using text the judge never sees.
