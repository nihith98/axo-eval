# axo-eval — Agent Answer Accuracy

**How accurately do AI models (ChatGPT, Claude, coding agents) answer real developer questions about *your* docs — and does your `llms.txt` actually help?**

axo-eval derives realistic developer questions from your documentation, asks a model each question twice — **cold** (no context) and **grounded** (with your site's `llms.txt` in context) — grades every answer against your own docs with an LLM judge, and produces a shareable report of exactly what models get wrong.

```
  Agent Answer Accuracy — Acme Docs
  target anthropic:claude-sonnet-5 · grounding llms.txt

  Cold (no context):      42%   (3✓ 4~ 5✗, 3 hallucinations)
  Grounded (llms.txt):    88%   (9✓ 3~ 0✗, 0 hallucinations)
  Grounding delta:        +46%
```

## Quick start

```bash
# Demo the full pipeline offline (no API keys):
npx axo-eval run https://docs.yourproduct.dev --mock

# Real run — works with ANY OpenAI-compatible endpoint:
export LLM_API_KEY=sk-...              # your provider's key
export LLM_MODEL=gpt-4.1               # model for all roles
npx axo-eval run https://docs.yourproduct.dev

# Claude via Anthropic's OpenAI-compatible endpoint:
LLM_BASE_URL=https://api.anthropic.com/v1/ LLM_MODEL=claude-sonnet-5 \
  npx axo-eval run https://docs.yourproduct.dev

# Local model via Ollama (keyless):
npx axo-eval run https://docs.yourproduct.dev --base-url http://localhost:11434/v1 --target llama3.1

# Different judge vs target:
LLM_JUDGE_MODEL=gpt-4.1 npx axo-eval run https://docs.yourproduct.dev --target gpt-4.1-mini
```

axo-eval is **provider-neutral by design**: every LLM call (target answers, question derivation, and the LLM judge) speaks the OpenAI-compatible Chat Completions standard, so it plugs into OpenAI, Anthropic, OpenRouter, LiteLLM, Groq, Azure, vLLM, Ollama, or any gateway — no vendor SDK lock-in.

Outputs land in `./axo-eval-report/`: `report.html` (shareable), `report.json` (canonical, schema v1), `badge.svg` (embed it), `summary.md`.

## GitHub Action

Re-check accuracy in CI whenever your docs change:

```yaml
- uses: your-org/axo-eval@v1
  with:
    url: https://docs.yourproduct.dev
    min-score: 70
    model: gpt-4.1                        # any model on your endpoint
    api-key: ${{ secrets.LLM_API_KEY }}
    # base-url: https://openrouter.ai/api/v1   # optional: any OpenAI-compatible endpoint
```

## Web playground

```bash
npm install && npm run build
npm run dev -w apps/playground   # http://localhost:8787
```

Paste a URL, watch the run, download the report. Mock mode works with zero keys.

## How it works

1. **Ingest** — discovers `llms-full.txt`/`llms.txt` at your origin root (falls back to `sitemap.xml`, then same-origin links), extracts readable text from up to 25 pages.
2. **Question derivation** — a (typically cheap) model generates realistic developer questions, each anchored to a verbatim source passage.
3. **Dual-condition run** — the target model answers each question cold and grounded.
4. **LLM-as-judge** — each answer is graded `correct` / `partial` / `incorrect` (+ hallucination flag) against the source passage *only*.
5. **Report** — accuracy per condition, the cold-vs-grounded delta, and every wrong answer next to what your docs actually say.

Sites without an `llms.txt` still get a report — the grounded condition uses extracted page text, answering "what would grounding do for you".

## Repo layout

- `packages/core` — pipeline library (`@axo/core`)
- `packages/cli` — the `axo-eval` CLI
- `apps/playground` — web playground (Hono)
- `action.yml` — composite GitHub Action
- `.claude/` — project AI agents + skills (see `CLAUDE.md`)

## Development

```bash
npm install
npm test          # vitest — all tests run offline against a fixture site
npm run build     # tsc -b
```

CI never calls live LLM APIs; everything runs in mock mode.
