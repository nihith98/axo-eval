# axo-eval — full-param local test command (Ollama / local Llama)

Copy-paste block for testing every CLI flag against a locally hosted, OpenAI-compatible
endpoint (e.g. Ollama serving a Llama model). No API key needed for a keyless local server.

## Prereqs

```bash
# Ollama example — swap for llama.cpp's server, LM Studio, vLLM, etc.
# as long as it exposes an OpenAI-compatible /v1 endpoint.
ollama pull llama3.1
ollama serve   # exposes http://localhost:11434/v1
```

## Full command (every flag, defaults shown as comments)

```bash
npx axo-eval run https://docs.example.com \
  --base-url http://localhost:11434/v1 \
  --target llama3.1 \
  --judge llama3.1 \
  --question-model llama3.1 \
  --questions 12 \
  --pages 25 \
  --grounding-chars 60000 \
  --chunk-size 2400 \
  --max-chunks 24 \
  --chunks-per-page 3 \
  --min-quote-chars 40 \
  --ctx 4096 \
  --target-temperature 0.7 \
  --judge-temperature 0 \
  --question-temperature 0 \
  --seed 42 \
  --out ./axo-eval-report \
  --min-score 60 \
  --json
```

Replace `https://docs.example.com` with the docs site you want to evaluate.

## Param-by-param

| Flag                     | Meaning                                                                                                                                                                  | Default if omitted                     |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------- |
| `<url>` (positional)     | Docs site to crawl and evaluate                                                                                                                                          | — required                             |
| `--base-url`             | OpenAI-compatible endpoint. Overrides `LLM_BASE_URL` env                                                                                                                 | `https://api.openai.com/v1`            |
| `--target`               | Model under test — the one whose answers get scored                                                                                                                      | `LLM_TARGET_MODEL` → `LLM_MODEL` env   |
| `--judge`                | Model that grades target answers as correct/partial/incorrect                                                                                                            | `LLM_JUDGE_MODEL` → `LLM_MODEL` env    |
| `--question-model`       | Model that derives eval questions from the docs                                                                                                                          | `LLM_QUESTION_MODEL` → `LLM_MODEL` env |
| `--questions`            | Max questions to derive from the docs                                                                                                                                    | `12`                                   |
| `--pages`                | Max pages to ingest from the site                                                                                                                                        | `25`                                   |
| `--grounding-chars`      | Max size (chars) of the grounding doc handed to the target model                                                                                                         | `60000`                                |
| `--chunk-size`           | Chunk size (chars) used during question derivation                                                                                                                       | `2400`                                 |
| `--max-chunks`           | Total chunk budget across all ingested pages                                                                                                                             | `24`                                   |
| `--chunks-per-page`      | Max chunks taken from any single page                                                                                                                                    | `3`                                    |
| `--min-quote-chars`      | Minimum source-quote length; shorter quotes are dropped                                                                                                                  | `40`                                   |
| `--ctx`                  | Target endpoint's context window (tokens). Every prompt is budgeted to fit — **essential for small local models**                                                        | none (unbounded)                       |
| `--target-temperature`   | Sampling temperature for the model under test                                                                                                                            | provider default (what real users get) |
| `--judge-temperature`    | Judge sampling temperature                                                                                                                                               | `0` (deterministic)                    |
| `--question-temperature` | Question-derivation sampling temperature                                                                                                                                 | `0`                                    |
| `--seed`                 | Sampling seed, sent on every role's request. **Does not guarantee reproducible runs** — it is only as deterministic as the endpoint's seed support, and question derivation has been observed to diverge under identical flags on a local OpenAI-compatible endpoint (D16, seen on 0.1.5 and 0.1.6) | none                                   |
| `--preset <name>`        | Apply a bundle of the above tuned for a scenario. Only `local-small` exists today (~4k-context local models like Ollama gemma); explicit flags still win over the preset | none                                   |
| `--out`                  | Output directory for `report.json` / `report.html` / `badge.svg` / `summary.md` / `questions-audit.json`                                                                 | `./axo-eval-report`                    |
| `--min-score`            | Exit non-zero if grounded accuracy is below this percentage (0–100)                                                                                                      | none (always exit 0 on success)        |
| `--mock`                 | Use the deterministic mock model — no LLM calls, no API keys, still fetches the URL                                                                                      | off                                    |
| `--json`                 | Print the report JSON to stdout instead of the human summary                                                                                                             | off                                    |
| `-h`, `--help`           | Show CLI help                                                                                                                                                            | —                                      |

## Small/local-model shortcut

For a small local model (limited context), the `local-small` preset sets sane
defaults in one flag — explicit flags after it still override:

```bash
npx axo-eval run https://docs.example.com \
  --base-url http://localhost:11434/v1 \
  --target gemma3:4b \
  --preset local-small
```

`local-small` sets: `questions=6`, `pages=10`, `chunk-size=800`,
`grounding-chars=3000`, `ctx=4096`. The chunk budget derives from `--questions`.

## Zero-setup sanity check (no LLM, no network cost)

```bash
npx axo-eval run https://docs.example.com --mock --out ./demo
```
