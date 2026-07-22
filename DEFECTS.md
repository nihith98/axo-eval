# Defect Backlog

Known issues to triage later. Newest first. Not blocking release; captured so they
aren't lost. Each entry: symptom → repro → suspected cause → proposed fix.

Status legend: `open` · `investigating` · `fixed` · `wontfix`

---

## D2 — Question derivation crashes on non-JSON preamble from small local models

- **Status:** fixed (0.1.2) — `extractJson` now scans for the first *parseable* balanced
  JSON value (string-aware), skipping bracket-shaped prose like `[Dashboard]`; the retry
  appends a JSON-only corrective reprompt. See `packages/core/src/llm/client.ts`.
- **Severity:** high (makes real (non-mock) runs against small local models unusable)
- **Area:** `packages/core` — `llm/client.ts` (`extractJson`), `pipeline/questions.ts`, `llm/openai.ts`
- **Reported:** 2026-07-22, Ollama `gemma4-gpu:latest` against https://docs.stripe.com/

### Symptom
```
Error: Question derivation produced no usable questions.
Cause: Question derivation failed: Unexpected token 'D', "[Dashboard]"... is not valid JSON
```
Ingestion succeeds (25 pages fetched), then derivation hard-fails while parsing the
question model's output.

### Repro
```
npx axo-eval run https://docs.stripe.com/ --base-url http://localhost:11434/v1 --target gemma4-gpu:latest
```
(No `--mock`; question model = target model = a small local Ollama model.)

### Suspected cause
Two compounding issues:
1. **`extractJson` is too naive** ([client.ts:74](packages/core/src/llm/client.ts#L74)). It grabs the
   *first* `[` or `{` in the output and the *last* matching bracket, then `JSON.parse`s the
   slice. When the model prefaces its answer with prose that contains a markdown link
   label — Stripe docs are full of `[Dashboard]`, `[API keys]`, etc. — the first `[` is
   inside that prose, not the JSON array, so the slice starts with `[Dashboard]…` and
   parse dies on the `D`.
2. **No JSON mode is requested** ([openai.ts:48](packages/core/src/llm/openai.ts#L48)). The request
   sends no `response_format: { type: 'json_object' }` and no temperature control, so
   small models (gemma 4B) freely wrap the JSON in explanatory prose. Large hosted models
   usually don't, which is why this only shows up on local setups.
3. **The retry is a no-op** ([questions.ts:189](packages/core/src/pipeline/questions.ts#L189)). The
   two attempts send the *identical* prompt — the second try has no corrective "return only
   JSON" signal, so a model that prosed once proses again.

### Proposed fix (directions, not yet chosen)
- Harden `extractJson` to scan for a *balanced, parseable* JSON value (bracket-depth scan,
  skip brackets inside strings; try candidates until one parses) instead of first-bracket…last-bracket.
- Request `response_format: { type: 'json_object' }` when talking to endpoints that support
  it (OpenAI + Ollama both do); degrade gracefully if the endpoint rejects it.
- On parse failure, retry with a corrective reprompt ("Return ONLY the JSON array, no prose")
  rather than resending the same prompt.
- Consider lowering temperature for the question/judge roles.

---

## D1 — Playground rate limit has no off-switch for local/self-hosted use

- **Status:** fixed (0.1.2) — `RATE_LIMIT_PER_HOUR <= 0` and `MAX_CONCURRENT_RUNS <= 0` now
  disable each guardrail. See `apps/playground/src/server.ts`.
- **Severity:** medium (annoyance for local Ollama users; correct for the hosted deployment)
- **Area:** `apps/playground` — `src/server.ts`
- **Reported:** 2026-07-22

### Symptom
```
error: Rate limit reached — try again later or use the CLI.
```
after 3 non-mock runs within an hour from the same IP, even when pointed at a free local
Ollama endpoint where the limit serves no purpose.

### Suspected cause
`RATE_LIMIT_PER_HOUR` (default 3) per-IP hourly counter at
[server.ts:52](apps/playground/src/server.ts#L52). It's an abuse guardrail meant for the public
hosted playground. It's env-configurable, but there is **no clean disable**: setting it to
`0` still lets the first run through and then blocks every subsequent one (the counter starts
at 1), so users have to set an absurdly high number.

### Proposed fix
Treat `RATE_LIMIT_PER_HOUR <= 0` as **unlimited** (and likewise `MAX_CONCURRENT_RUNS <= 0`),
giving local/self-hosted deployments a real off-switch while keeping the guardrails on by
default for the hosted playground.

### Workaround (today)
```powershell
$env:RATE_LIMIT_PER_HOUR = 1000; $env:MAX_CONCURRENT_RUNS = 4; npm run dev -w apps/playground
```

---

## D0 — Playground build breaks when `dist/` is deleted but tsbuildinfo remains

- **Status:** worked around (runtime), hardening pending
- **Severity:** low
- **Area:** `apps/playground` — `package.json` build script
- **Reported:** 2026-07-22

### Symptom
```
Error: Cannot find module '…/apps/playground/dist/server.js'
```
from `npm run dev` even though the build script ran.

### Suspected cause
`tsc -b` is incremental: it reads `apps/playground/tsconfig.tsbuildinfo`, sees the inputs
unchanged, and emits nothing. If `dist/` was removed (clean, manual delete) while the
buildinfo stayed, the build is a silent no-op and there's no `dist/server.js` to run. Same
latent trap exists for `packages/cli` if its `dist` is ever deleted.

### Proposed fix
Make the playground (and cli) build self-healing — e.g. `"build": "tsc -b --force"`, or a
prebuild that clears stale state. Costs a fraction of a second at this project size.

### Workaround (already applied at runtime)
`npx tsc -b --force` regenerated `dist/` and `npm run dev` works again.
