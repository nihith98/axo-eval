# axo-eval — local dev cheat sheet

Env-var setup scripts (both shells) + setup/usage commands for running the
**playground** (`apps/playground`) and the **CLI** (`axo-eval`) locally against
a self-hosted, OpenAI-compatible endpoint (e.g. Ollama serving a Llama model).

All roles (`target`, `question`, `judge`) share the same four env vars:

| Var | Purpose | Local default used below |
|---|---|---|
| `LLM_BASE_URL` | OpenAI-compatible endpoint | `http://localhost:11434/v1` (Ollama) |
| `LLM_API_KEY` | Provider API key | unset — Ollama is keyless |
| `LLM_MODEL` | Default model for all roles | `llama3.1` |
| `LLM_TARGET_MODEL` / `LLM_QUESTION_MODEL` / `LLM_JUDGE_MODEL` | Per-role override | unset (falls back to `LLM_MODEL`) |

Playground-only guardrail vars: `PORT`, `MAX_CONCURRENT_RUNS`, `RATE_LIMIT_PER_HOUR`
(set either limit to `<= 0` to disable it for local/self-hosted use).

---

## 1. Playground (`apps/playground`)

### Setup

```bash
# from repo root
npm install
ollama pull llama3.1
ollama serve   # exposes http://localhost:11434/v1
```

### Set env vars — bash/zsh (`set-playground-env.sh`)

```bash
#!/usr/bin/env bash
# Source this, don't execute it: `source set-playground-env.sh`
export LLM_BASE_URL="http://localhost:11434/v1"
export LLM_API_KEY=""                 # keyless local endpoint
export LLM_MODEL="llama3.1"
export LLM_TARGET_MODEL=""            # falls back to LLM_MODEL when empty
export LLM_JUDGE_MODEL=""
export LLM_QUESTION_MODEL=""

export PORT="8787"
export MAX_CONCURRENT_RUNS="0"        # 0 = disabled, no concurrency cap locally
export RATE_LIMIT_PER_HOUR="0"        # 0 = disabled, no per-IP rate limit locally

echo "axo-eval playground env set: $LLM_BASE_URL / $LLM_MODEL, port $PORT"
```

### Set env vars — PowerShell (`set-playground-env.ps1`)

```powershell
# Dot-source this, don't execute it: `. .\set-playground-env.ps1`
$env:LLM_BASE_URL = "http://localhost:11434/v1"
$env:LLM_API_KEY = ""                 # keyless local endpoint
$env:LLM_MODEL = "llama3.1"
$env:LLM_TARGET_MODEL = ""            # falls back to LLM_MODEL when empty
$env:LLM_JUDGE_MODEL = ""
$env:LLM_QUESTION_MODEL = ""

$env:PORT = "8787"
$env:MAX_CONCURRENT_RUNS = "0"        # 0 = disabled, no concurrency cap locally
$env:RATE_LIMIT_PER_HOUR = "0"        # 0 = disabled, no per-IP rate limit locally

Write-Host "axo-eval playground env set: $env:LLM_BASE_URL / $env:LLM_MODEL, port $env:PORT"
```

### Usage

```bash
npm run dev -w apps/playground
# → http://localhost:8787
```

Open the UI, paste a docs URL, and the knobs in the form's "advanced" section
override the env-var defaults per run: the three model roles (target, question,
judge) plus run size and chunking (`questions`, `pages`, `grounding-chars`,
`chunk-size`, `max-chunks`, `chunks-per-page`, `min-quote-chars`). The server
clamps every numeric value regardless of what the client sends — see `num()` in
`src/server.ts`. Temperature and `--seed` are **not** exposed in the UI; they are
CLI-only. Health check: `curl http://localhost:8787/healthz`.

---

## 2. CLI (`axo-eval`)

### Setup

```bash
# from repo root, or globally via: npm install -g axo-eval
npm install
ollama pull llama3.1
ollama serve   # exposes http://localhost:11434/v1
```

### Set env vars — bash/zsh (`set-cli-env.sh`)

```bash
#!/usr/bin/env bash
# Source this, don't execute it: `source set-cli-env.sh`
export LLM_BASE_URL="http://localhost:11434/v1"
export LLM_API_KEY=""                 # keyless local endpoint
export LLM_MODEL="llama3.1"
export LLM_TARGET_MODEL=""
export LLM_JUDGE_MODEL=""
export LLM_QUESTION_MODEL=""

echo "axo-eval CLI env set: $LLM_BASE_URL / $LLM_MODEL"
```

### Set env vars — PowerShell (`set-cli-env.ps1`)

```powershell
# Dot-source this, don't execute it: `. .\set-cli-env.ps1`
$env:LLM_BASE_URL = "http://localhost:11434/v1"
$env:LLM_API_KEY = ""                 # keyless local endpoint
$env:LLM_MODEL = "llama3.1"
$env:LLM_TARGET_MODEL = ""
$env:LLM_JUDGE_MODEL = ""
$env:LLM_QUESTION_MODEL = ""

Write-Host "axo-eval CLI env set: $env:LLM_BASE_URL / $env:LLM_MODEL"
```

### Usage

```bash
# once env vars are set, --base-url/--target/--judge/--question-model are optional
npx axo-eval run https://docs.example.com

# fully explicit, no reliance on env vars (same effect):
npx axo-eval run https://docs.example.com \
  --base-url http://localhost:11434/v1 \
  --target llama3.1 --judge llama3.1 --question-model llama3.1

# small local model (limited context) shortcut:
npx axo-eval run https://docs.example.com \
  --base-url http://localhost:11434/v1 --target gemma3:4b --preset local-small

# zero-setup sanity check — no LLM calls, no API keys:
npx axo-eval run https://docs.example.com --mock --out ./demo
```

Full flag-by-flag reference (every option, defaults, `--preset` bundle): see
[`LOCAL_LLAMA_TESTING.md`](./LOCAL_LLAMA_TESTING.md).

---

## Verifying the endpoint before running either one

```bash
curl http://localhost:11434/v1/models
```

If this fails, `axo-eval` will fail the same way for both the playground and the
CLI — fix the endpoint first before debugging the eval run itself.
