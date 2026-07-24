# D1 — Playground rate limit has no off-switch for local/self-hosted use

- **Status:** fixed (0.1.2) — `RATE_LIMIT_PER_HOUR <= 0` and `MAX_CONCURRENT_RUNS <= 0` now
  disable each guardrail. See `apps/playground/src/server.ts`.
- **Severity:** medium (annoyance for local Ollama users; correct for the hosted deployment)
- **Area:** `apps/playground` — `src/server.ts`
- **Reported:** 2026-07-22
- **Fixed in:** 0.1.2

## Symptom
```
error: Rate limit reached — try again later or use the CLI.
```
after 3 non-mock runs within an hour from the same IP, even when pointed at a free local
Ollama endpoint where the limit serves no purpose.

## Suspected cause
`RATE_LIMIT_PER_HOUR` (default 3) per-IP hourly counter at
[server.ts:52](../apps/playground/src/server.ts#L52). It's an abuse guardrail meant for the public
hosted playground. It's env-configurable, but there is **no clean disable**: setting it to
`0` still lets the first run through and then blocks every subsequent one (the counter starts
at 1), so users have to set an absurdly high number.

## Fix
Treat `RATE_LIMIT_PER_HOUR <= 0` as **unlimited** (and likewise `MAX_CONCURRENT_RUNS <= 0`),
giving local/self-hosted deployments a real off-switch while keeping the guardrails on by
default for the hosted playground.

## Workaround (pre-fix)
```powershell
$env:RATE_LIMIT_PER_HOUR = 1000; $env:MAX_CONCURRENT_RUNS = 4; npm run dev -w apps/playground
```
