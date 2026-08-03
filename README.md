# axo-eval — Agent Answer Accuracy

[![npm](https://img.shields.io/npm/v/axo-eval)](https://www.npmjs.com/package/axo-eval)
[![CI](https://github.com/nihith98/axo-eval/actions/workflows/ci.yml/badge.svg)](https://github.com/nihith98/axo-eval/actions/workflows/ci.yml)
[![license](https://img.shields.io/npm/l/axo-eval)](./LICENSE)

**How accurately do AI models (ChatGPT, Claude, coding agents) answer real developer questions about *your* docs — and does your `llms.txt` actually help?**

axo-eval derives realistic developer questions from your documentation, asks a model each question twice — **cold** (no context) and **grounded** (with your site's `llms.txt` in context) — grades every answer against your own docs with an LLM judge, and produces a shareable report of exactly what models get wrong.

```
  Agent Answer Accuracy — Acme Docs
  target claude-sonnet-5 · grounding llms.txt

  Cold (no context):      42%   (3✓ 4~ 5✗, 3 hallucinations)
  Grounded (llms.txt):    88%   (9✓ 3~ 0✗, 0 hallucinations)
  Grounding delta:        +46%
```

axo-eval is **provider-neutral by design**: every LLM call (target answers, question derivation, and the LLM judge) speaks the OpenAI-compatible Chat Completions standard, so it plugs into OpenAI, Anthropic, OpenRouter, LiteLLM, Groq, Azure, vLLM, Ollama, or any gateway — no vendor SDK lock-in.

## Setup

### Prerequisites

- **Node.js ≥ 20** and npm (bundled with Node) — [nodejs.org](https://nodejs.org)
- Nothing else to install for the CLI itself — `npx axo-eval` fetches it on demand.
- To build the repo from source (playground, tests, contributing) you also need `git`.

Check your Node version:

<table>
<tr><th>Linux / macOS (bash/zsh)</th><th>Windows (PowerShell)</th></tr>
<tr><td>

```bash
node --version   # v20.x or newer
```

</td><td>

```powershell
node --version   # v20.x or newer
```

</td></tr>
</table>

### Zero-install quick start (just the CLI)

You don't need to clone this repo to run an eval — `npx` fetches `axo-eval` on the fly.

**Linux / macOS (bash/zsh):**

```bash
# Demo the full pipeline with no API keys — no LLM calls, but it still fetches the docs URL:
npx axo-eval run https://hono.dev --mock

# Real run — works with ANY OpenAI-compatible endpoint:
export LLM_API_KEY=sk-...              # your provider's key
export LLM_MODEL=gpt-4.1               # model for all roles
npx axo-eval run https://hono.dev

# Claude via Anthropic's OpenAI-compatible endpoint:
export LLM_BASE_URL=https://api.anthropic.com/v1/
export LLM_MODEL=claude-sonnet-5
npx axo-eval run https://hono.dev

# Local model via Ollama (keyless):
npx axo-eval run https://hono.dev --base-url http://localhost:11434/v1 --target llama3.1

# Different judge vs target:
export LLM_JUDGE_MODEL=gpt-4.1
npx axo-eval run https://hono.dev --target gpt-4.1-mini
```

**Windows (PowerShell):**

```powershell
# Demo the full pipeline with no API keys — no LLM calls, but it still fetches the docs URL:
npx axo-eval run https://hono.dev --mock

# Real run — works with ANY OpenAI-compatible endpoint:
$env:LLM_API_KEY = "sk-..."            # your provider's key
$env:LLM_MODEL = "gpt-4.1"             # model for all roles
npx axo-eval run https://hono.dev

# Claude via Anthropic's OpenAI-compatible endpoint:
$env:LLM_BASE_URL = "https://api.anthropic.com/v1/"
$env:LLM_MODEL = "claude-sonnet-5"
npx axo-eval run https://hono.dev

# Local model via Ollama (keyless):
npx axo-eval run https://hono.dev --base-url http://localhost:11434/v1 --target llama3.1

# Different judge vs target:
$env:LLM_JUDGE_MODEL = "gpt-4.1"
npx axo-eval run https://hono.dev --target gpt-4.1-mini
```

> Environment variables set with `export` (bash) or `$env:` (PowerShell) only last for the current shell session. To persist them, add the `export` lines to your `~/.bashrc`/`~/.zshrc`, or set them permanently on Windows with `[System.Environment]::SetEnvironmentVariable("LLM_API_KEY", "sk-...", "User")` (requires a new shell to take effect).

> Already have `OPENAI_API_KEY` (and optionally `OPENAI_BASE_URL`) exported? axo-eval reads those as fallbacks when the matching `LLM_*` vars are unset, so an existing OpenAI key just works — you only need to set `LLM_MODEL` to choose the model.

Outputs land in `./axo-eval-report/`: `report.html` (shareable), `report.json` (canonical, schema v1), `badge.svg` (embed it), `summary.md`, and `questions-audit.json` (the derivation record — chunks fed to the question model and its verbatim output, for debugging a run; `auditSchemaVersion` 2, one entry per per-chunk derivation call in `derivationCalls`).

### Running from a clone (for development or the web playground)

**Linux / macOS (bash/zsh):**

```bash
git clone https://github.com/nihith98/axo-eval.git
cd axo-eval
npm install
npm run build
node packages/cli/bin/axo-eval.js run https://hono.dev --mock
```

**Windows (PowerShell):**

```powershell
git clone https://github.com/nihith98/axo-eval.git
cd axo-eval
npm install
npm run build
node packages/cli/bin/axo-eval.js run https://hono.dev --mock
```

`npm install` / `npm run build` / `npm test` are identical on both platforms — npm scripts run through Node, not the shell, so nothing else here is OS-specific.

## GitHub Action

Re-check accuracy in CI whenever your docs change:

```yaml
- uses: nihith98/axo-eval@v1
  with:
    url: https://hono.dev
    min-score: 70
    model: gpt-4.1                        # any model on your endpoint
    api-key: ${{ secrets.LLM_API_KEY }}
    # base-url: https://openrouter.ai/api/v1   # optional: any OpenAI-compatible endpoint
```

## Web playground

Runs locally on both platforms via the same npm scripts:

**Linux / macOS (bash/zsh):**

```bash
npm install && npm run build
npm run dev -w apps/playground   # http://localhost:8787
```

**Windows (PowerShell):**

```powershell
npm install; npm run build
npm run dev -w apps/playground   # http://localhost:8787
```

Then open `http://localhost:8787` in a browser. Paste a docs URL, watch the run, download the report. Mock mode works with zero keys. To point the playground at a real provider instead of mock mode, set `LLM_API_KEY`/`LLM_MODEL`/`LLM_BASE_URL` (see [Setup](#setup)) before `npm run dev`.

## How it works

1. **Ingest** — discovers `llms-full.txt`/`llms.txt` at your origin root (falls back to `sitemap.xml`, then same-origin links), extracts readable text from up to 25 pages.
2. **Question derivation** — a (typically cheap) model generates realistic developer questions, each anchored to a verbatim source passage and tagged with a category: `direct` (answer stated plainly), `semantic-stress` (plausible-but-wrong bait), `ambiguous` (missing a qualifier the docs resolve), or `edge-case` (a boundary condition, which the docs may or may not state) — a mix that stress-tests more than "is it in the docs."
3. **Dual-condition run** — the target model answers each question cold and grounded.
4. **LLM-as-judge** — each answer is graded `correct` / `partial` / `incorrect` (+ hallucination flag) against the source passage *only*.
5. **Report** — accuracy per condition (overall and broken down by question category), the cold-vs-grounded delta, and every wrong answer next to what your docs actually say.

Sites without an `llms.txt` still get a report — the grounded condition uses extracted page text, answering "what would grounding do for you".

## Repo layout

- `packages/core` — pipeline library (`@axo/core`)
- `packages/cli` — the `axo-eval` CLI
- `apps/playground` — web playground (Hono)
- `action.yml` — composite GitHub Action
- `.claude/` — project AI agents + skills (see `CLAUDE.md`)

## Development

**Linux / macOS (bash/zsh):**

```bash
npm install
npm test          # vitest — all tests run offline against a fixture site
npm run build     # tsc -b
```

**Windows (PowerShell):**

```powershell
npm install
npm test          # vitest — all tests run offline against a fixture site
npm run build     # tsc -b
```

CI never calls live LLM APIs; everything runs in mock mode.

### Troubleshooting

- **`command not found: npx` / `npx : The term 'npx' is not recognized`** — Node.js isn't installed or isn't on `PATH`. Reinstall from [nodejs.org](https://nodejs.org) and open a new shell.
- **PowerShell blocks scripts** (`cannot be loaded because running scripts is disabled on this system`) — this affects npm's `.ps1` shims. Run PowerShell as your normal user (not elevated) and use `npx.cmd`/`npm.cmd` if the bare command is blocked, or ask an admin to set an execution policy of at least `RemoteSigned` for your user scope.
- **`EACCES`/permission errors on Linux/macOS** during global installs — avoid `sudo npm install -g`; use `npx` (no install needed) or a Node version manager (nvm/fnm) instead.
- **Env vars "disappear" in a new terminal tab** — both `export` and `$env:` are session-scoped by default; see the persistence note under [Setup](#setup).
