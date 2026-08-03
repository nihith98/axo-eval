# Leaderboard batch runbook

Run the eval against 30-50 known devtools/OSS docs sites and publish a ranked
"State of Agent Answer Accuracy" report. This is a manual, budgeted batch —
never run it from CI.

## 1. Prepare

- `sites.txt`: one docs URL per line (pick tools with real developer mindshare).
- Cost estimate before running: per site ≈ `questions × (2 target + 2 judge calls)` for the eval
  itself, **plus derivation, which is one call per chunk, not one per run**: up to
  `ceil(questions × 1.5)` chunks (`CHUNK_MARGIN`), each allowed one corrective retry — so at
  most `ceil(questions × 1.5) × 2` question-model calls. At 12 questions that is 48 target+judge
  calls and up to 36 derivation calls, against the single derivation call this line assumed
  before per-chunk derivation landed. Derivation calls are small (≤512 completion tokens) and
  the question model is normally the cheap one, but on a 50-site batch the count is what
  triggers rate limits — check your endpoint's per-minute ceiling, not just the bill.
  With 12 questions and a cheap question model + mid-tier judge, budget ≈ $0.10-0.20 per site.
- Configure the endpoint: export `LLM_BASE_URL`, `LLM_API_KEY`, `LLM_MODEL`
  (optionally `LLM_QUESTION_MODEL` cheap + `LLM_JUDGE_MODEL` strong). Any
  OpenAI-compatible provider or gateway works; a gateway like OpenRouter/LiteLLM
  lets the leaderboard cover multiple target models in one run.

## 2. Run

```bash
mkdir -p out
while read -r url; do
  slug=$(echo "$url" | sed -E 's~https?://~~; s~[^a-zA-Z0-9]+~-~g; s~-$~~')
  echo "=== $url"
  npx axo-eval run "$url" --out "out/$slug" || echo "FAILED: $url" >> out/failures.txt
  sleep 5   # be polite
done < sites.txt
```

## 3. Aggregate

Rank by grounded accuracy (desc), with cold accuracy and delta columns:

```bash
node -e '
const fs = require("fs"), path = require("path");
const rows = [];
for (const dir of fs.readdirSync("out")) {
  const f = path.join("out", dir, "report.json");
  if (!fs.existsSync(f)) continue;
  const r = JSON.parse(fs.readFileSync(f, "utf8"));
  rows.push({ site: r.site.title ?? r.site.url, cold: r.scores.cold.accuracy, grounded: r.scores.grounded.accuracy, delta: r.scores.delta, grounding: r.groundingSource });
}
rows.sort((a, b) => b.grounded - a.grounded);
console.log("| # | Site | Cold | Grounded | Δ | Grounding |");
console.log("|---|---|---|---|---|---|");
rows.forEach((r, i) => console.log(`| ${i + 1} | ${r.site} | ${Math.round(r.cold * 100)}% | ${Math.round(r.grounded * 100)}% | ${r.delta >= 0 ? "+" : ""}${Math.round(r.delta * 100)}% | ${r.grounding} |`));
'
```

## 4. Publish + outreach

- Write up findings (aggregate stats: median cold accuracy, median delta, % of sites with llms.txt).
- Ship the post with the table, then email each evaluated team their own `report.html`:
  "here's what agents get wrong about you, free."
- Track responses per the demand-signal rubric in `AXO-Thin-Slice-Overview.md` §6
  (kept on the `archive/pre-generation-docs` branch, under `Pre-Generation-Documents/`).
