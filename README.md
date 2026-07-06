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

# Real run (needs ANTHROPIC_API_KEY):
export ANTHROPIC_API_KEY=sk-ant-...
npx axo-eval run https://docs.yourproduct.dev

# Test a different model, cap cost:
npx axo-eval run https://docs.yourproduct.dev --target anthropic:claude-haiku-4-5 --questions 8
```

Outputs land in `./axo-eval-report/`: `report.html` (shareable), `report.json` (canonical, schema v1), `badge.svg` (embed it), `summary.md`.

## GitHub Action

Re-check accuracy in CI whenever your docs change:

```yaml
- uses: your-org/axo-eval@v1
  with:
    url: https://docs.yourproduct.dev
    min-score: 70
    anthropic-api-key: ${{ secrets.ANTHROPIC_API_KEY }}
```

## Web playground

```bash
npm install && npm run build
npm run dev -w apps/playground   # http://localhost:8787
```

Paste a URL, watch the run, download the report. Mock mode works with zero keys.

## How it works

1. **Ingest** — discovers `llms-full.txt`/`llms.txt` at your origin root (falls back to `sitemap.xml`, then same-origin links), extracts readable text from up to 25 pages.
2. **Question derivation** — a cheap model generates realistic developer questions, each anchored to a verbatim source passage.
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
