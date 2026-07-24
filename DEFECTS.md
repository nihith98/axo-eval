# Defect Backlog

Index of known issues and tracked tasks, newest first. Each row is a one-line summary;
click the ID for the full write-up (symptom, repro, root cause, fix, evidence) in
[`defects/`](defects/). Not blocking release; captured so they aren't lost.

Status legend: `open` · `investigating` · `fixed` · `fixed (pending release)` · `worked around` · `wontfix`

| ID | Description | Root cause | Fix | Status | Fixed in |
|---|---|---|---|---|---|
| [D7](defects/D7-release-0.1.3.md) | **[task]** Ship the D3/D4/D5/**D6** fixes as npm release 0.1.3 | Fixes are built & tested but unreleased on `main`; published npm is still 0.1.2 | Prep done: bumps (core→cli→playground)+verify (87 tests)+pack smoke test green. Publish→tag `v0.1.3`→move `v1`→GitHub release pending maintainer 2FA | open (prep complete) | 0.1.3 (target) |
| [D6](defects/D6-grounding-uses-index-not-content.md) | Grounded condition scores below cold on `llms.txt`-index sites | Grounding = the raw `llms.txt` link index truncated & stuffed whole; the tested fact lives in per-page `.md` never put in context | New `planGrounding`: ground in real page content — `full-context` when it fits, else `navigated-retrieval` of the answer's page; record `groundingMode`. Never stuff the index (before/after delta −50%→+50%) | fixed (pending release) | 0.1.3 (pending) |
| [D5](defects/D5-judge-non-json.md) | Judge returns non-JSON on small local models, silently zeroing the score | Judge had no JSON-only retry or hardened prompt, and a 512-token cap truncated verbose verdicts → dropped from scoring | JSON-only corrective retry + hardened prompt + judge cap 512→1024 + "0 graded" warning (0%→100% strict JSON on gemma) | fixed (pending release) | 0.1.3 (pending) |
| [D4](defects/D4-llm-output-not-auditable.md) | LLM output was not auditable — no record of what the model returned | Raw completions were never persisted; a hard-fail wrote nothing to disk | `EvalAudit` sink threaded through `runEval`; CLI writes `questions-audit.json` on every run | fixed (pending release) | 0.1.3 (pending) |
| [D3](defects/D3-opaque-no-questions.md) | "No usable questions" is opaque when the model returns off-schema JSON | Items lacking `question`/`quote` (wrapper objects, renamed fields) were dropped silently; hard-fail filter missed the path | Recover wrapper shape, warn with the actual keys seen, broaden the cause filter | fixed (pending release) | 0.1.3 (pending) |
| [D2](defects/D2-derivation-json-crash.md) | Question derivation crashes on non-JSON preamble (`[Dashboard]…`) | Naive `extractJson` sliced first-bracket…last-bracket, hitting markdown link labels in prose; retry resent the same prompt | Balanced, string-aware scan for the first parseable JSON value + JSON-only corrective retry | fixed | 0.1.2 |
| [D1](defects/D1-rate-limit-off-switch.md) | Playground rate limit has no off-switch for local/self-hosted use | `RATE_LIMIT_PER_HOUR`/`MAX_CONCURRENT_RUNS` had no disable; `0` still blocked after the first run | Treat `<= 0` as unlimited for both guardrails | fixed | 0.1.2 |
| [D0](defects/D0-playground-build-tsbuildinfo.md) | Playground `npm run dev` fails with "Cannot find module dist/server.js" | Incremental `tsc -b` emits nothing after `dist/` is deleted but `tsconfig.tsbuildinfo` remains | `npx tsc -b --force` regenerates dist; self-healing build (`tsc -b --force`) still pending | worked around | — |

## Conventions

- One detail file per entry in [`defects/`](defects/), named `D<n>-<slug>.md`.
- New entries get the next `D<n>` id and a new row at the **top** of the table.
- Keep the table cells to one line each; put symptoms, repros, code refs, and evidence in the detail file.
- When a fix ships, set **Status** to `fixed` and **Fixed in** to the released version.
