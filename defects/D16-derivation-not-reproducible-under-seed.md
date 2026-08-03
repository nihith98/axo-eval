# D16 — Question derivation is not reproducible under a fixed seed

- **Status:** open
- **Severity:** high (silently invalidates every cross-run and cross-version comparison)
- **Area:** `packages/core` — question derivation; `OpenAiCompatClient.complete`
- **Reported:** 2026-08-01 — external eval-harness test suite, axo-eval 0.1.5 via Ollama
- **Re-confirmed:** 2026-08-01 on 0.1.6, different model and corpus (see below)
- **Fixed in:** —

## Symptom

Two invocations with **every flag identical**, against an unchanged corpus, derive
**different question sets**. The eval is therefore not measuring the same thing twice,
which undermines any before/after or version-to-version accuracy comparison.

Observed across 8 runs of 0.1.5 against one unchanging 4-page site
(`llms.txt` index; 3 chunks of ~600 chars budgeted at `--ctx 4096`), target/judge/question
model all `gemma4:e4b` on a local Ollama endpoint. Three distinct question sets appeared.
Labelling them A, B and C:

| `--target-temperature` | `--seed` | question set | runs |
|---|---|---|---|
| 0 | 42 | A | 2 — **agreed** |
| 0 | 43 | B | 1 |
| 0 | 44 | B | 1 |
| 0.8 | 42 | B, then C | 2 — **diverged** |
| 0.8 | 43 | B | 1 |
| 0.8 | 44 | B | 1 |

The decisive row is the last pair: `--target-temperature 0.8 --seed 42` run twice, same
corpus, same version, produced two different question sets. Set B and set A overlap by a
Jaccard coefficient of 0.500 — they are not near-duplicates, they are different questions.

Note the row above it: `--target-temperature 0 --seed 42` **did** reproduce across two
runs. That does not rescue the guarantee — a single confirmed divergence under identical
inputs is enough to retire a claim of reproducibility — but it is recorded here because
omitting it would misrepresent the strength of the evidence. n is small: 2 repeated cells,
of which 1 diverged.

### Still present in 0.1.6, on different hardware and a different corpus

Re-checked 2026-08-01 against **0.1.6**, with a different local model and a different site —
a large public documentation site reached through its `llms.txt` index rather than the small
static site above. 5 runs of one configuration, every flag identical, `--question-temperature 0`,
`--target-temperature 0.8`, seeds 42–46, `--questions 4` over a 3-chunk corpus.

The corpus was byte-identical across all 5 runs (same normalized chunk texts), and the derived
question set **still diverged**: run 1 produced one set, runs 2–5 produced a different set which
they then agreed on. So the divergence is not specific to 0.1.5, not specific to one model, and
not an artifact of a tiny hand-made corpus.

**n, including what agrees:** 5 runs, 2 distinct question sets, 1 divergence — and 4 consecutive
runs that did reproduce each other. As above, the runs that agreed do not rescue the guarantee,
but omitting them would overstate the failure rate. Nothing here establishes a mechanism; it
only widens the range of conditions under which the symptom appears.

## Root cause

**Not established.** What is ruled out: the pipeline does send the parameters. 0.1.5's
derivation call passes `temperature: opts.temperature ?? 0` and `seed: opts.seed`, and
`OpenAiCompatClient.complete` puts both on the request body when defined. So this is not
D11 regressing, and not a missing code path.

What remains: the endpoint is free to ignore or only weakly honour `seed`, and a local
server's batching, KV-cache reuse, or resident-model state can perturb sampling between
requests that are byte-identical at the HTTP layer. Whatever the mechanism, the effect is
the same from a caller's perspective — and the pipeline has no way to notice it happened.

## Proposed fix

Two parts, in order of value:

1. **Detect it.** Record a stable hash over the normalized derived question texts in
   `EvalAudit` (order-independent, whitespace- and case-normalized). Two runs that were
   supposed to be replicates then differ visibly in one field, instead of silently
   differing in what was asked. This is cheap and is worth doing regardless of the cause.
2. **Stop promising it.** — **done 2026-08-03.** `--help` read `--seed <n>  Sampling seed
   for reproducible runs (all roles)`. On this evidence that guarantee does not hold for the
   derivation role against an OpenAI-compatible local endpoint, so the claim was dropped in
   `packages/cli/src/cli.ts` (`--help`), `packages/core/src/types.ts` (`EvalConfig.seed`),
   `LOCAL_LLAMA_TESTING.md`, and the `axo-eval-pipeline` skill. The flag still works and is
   still sent on every role's request — only the reproducibility promise is gone.

A third option — pinning the question set explicitly (`--questions-from <file>`) — would
make controlled comparison possible even while the underlying nondeterminism stands, and
is the only one of the three that unblocks version-to-version accuracy work outright.

## Reproduction

Point the two runs at any small docs site that does not change between them, and use a
local endpoint:

```
axo-eval run <url> --base-url http://localhost:11434/v1 \
  --target <model> --judge <model> --question-model <model> \
  --questions 4 --pages 10 --ctx 4096 \
  --chunk-size 600 --max-chunks 3 --chunks-per-page 1 --min-quote-chars 40 \
  --grounding-chars 3000 \
  --question-temperature 0 --judge-temperature 0 --target-temperature 0.8 \
  --seed 42 --out ./run-a
```

Repeat with `--out ./run-b`, then compare the derived question texts in the two
`questions-audit.json` files. They are expected to be identical; they are not always.
Divergence did not reproduce on every repeat, so more than one pair may be needed.

## Related

- [D11] — added the temperature/seed control whose guarantee this contradicts.
- [D8], [D14] — earlier derivation-robustness work; this is not a parsing failure, the
  model returns valid output both times.
