# D9 — No context-window awareness: silent prompt truncation and full-window maxTokens

- **Status:** fixed (pending release)
- **Severity:** high (root cause of most D8 derivation failures; also silently degrades runs that *appear* to succeed)
- **Area:** `packages/core` — `pipeline/questions.ts`, `pipeline/runner.ts`, `llm/openai.ts`, config/`DEFAULTS`
- **Reported:** 2026-07-24 — 0.1.3 local-model run matrix (`E:\Fable5\eval_reports\0.1.3\`)
- **Fixed in:** 0.1.4 (pending)

## Fix (0.1.4)
New `pipeline/budget.ts`: `estimateTokens()` (~4 chars/token) and `planCompletion()` size every
call's `max_tokens` to the room the prompt leaves (never the whole window — the run-04 empty-output
bug) and flag `promptOverflow` when the prompt exceeds 70% of the window. `deriveQuestions` trims
trailing chunks until the derivation prompt fits that safe fraction and warns; answers and judging
budget their completions the same way. New `--ctx <tokens>` config/flag carries the window, and the
`local-small` preset bundles the validated 4k-context settings. Covered by `test/budget.test.ts`
plus context-window cases in `test/questions.test.ts` and `test/prompt-robustness.test.ts`.

## Symptom
On a 4096-token model the pipeline either silently truncates its prompts (a run that *looks*
healthy in the report was built on a fraction of the intended context) or emits empty/cut-off
completions that kill the run. The defaults assume a frontier-scale window.

## Root cause
Nothing in the pipeline knows the endpoint's context length, and several defaults are sized for a
huge window:
1. **Oversized derivation prompt.** Default 24×2400-char chunks → a 55.7k-char prompt (~14k tokens).
   On a 4k-ctx server Ollama silently truncates the input; the model never sees most of the chunks
   it "sampled", yet the run reports clean results (run-01).
2. **`maxTokens: 4096` for derivation** (`questions.ts`) — the *entire* window requested for output,
   so prompt + completion can never coexist. Near-boundary prompts (~12–14k chars) fit as input but
   leave no room to generate → immediate EOS (empty) or mid-JSON cutoff (runs 04/05/06).
3. **The danger zone is near the boundary, stochastically.** run-03 succeeded where 02/04/05/06
   failed on similar prompt sizes — at temperature 1.0 ([D11]) derivation success becomes a coin flip.

## Evidence
- run-01: `derivationPrompt` 55,708 chars, report looked healthy — but the model was truncated.
- run-04: prompt 14,168 chars (~3.7k tok, fits 4k) → **empty** completion on both attempts.
- run-05/06: empty attempt 1, cut-off attempt 2.
- Ollama `/api/show` for the model reports `context_length: 4096` (`model-info.json`).
- Grounding budgets tell the same story from the other side: 2–3k grounding chars scored *better*
  than the 60k default (run-03/07/08 vs run-01), so smaller is both safer and cheaper.

## Proposed fix
1. **`--ctx <tokens>` flag** (plus optional auto-probe of `/api/show` for Ollama; the OpenAI-compat
   standard doesn't expose ctx, so a flag with probe fallback is right). Derive all budgets from it.
2. **Budget completion tokens**: `maxTokens ≈ ctx − estimatedPromptTokens − margin` (chars/4 heuristic).
3. **Budget prompts to ≤~50% of ctx** — reserve the rest for generation; never sit at the boundary.
4. **Warn on likely truncation** in `report.warnings` when an estimated prompt exceeds the window,
   so silent degradation (run-01) becomes visible.
5. Ship a documented `--preset local-small` mapping to the validated run-07 config:
   `--questions 6 --pages 10 --chunk-size 800 --max-chunks 5 --chunks-per-page 1 --grounding-chars 3000`.

## Related
- [D8] — salvage/retry mitigates the *symptoms*; D9 removes the *cause*.
- [D11] — temperature control makes the near-boundary behavior deterministic instead of a coin flip.
