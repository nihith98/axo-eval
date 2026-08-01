# I13 — `questions-audit.json` is unversioned, and its shape has already forked

- **Status:** open
- **Priority:** medium (silently mis-measures derivation metrics for any downstream consumer)
- **Area:** `packages/core` — `EvalAudit`; `packages/cli` — audit serialization
- **Reported:** 2026-08-01 — external eval-harness test suite, axo-eval 0.1.5 and 0.1.6 via Ollama
- **Shipped in:** —

## Finding

`report.json` carries a `schemaVersion` field, so a downstream consumer can tell which
report contract it is reading. `questions-audit.json` carries no equivalent. Its top-level
keys are `url`, `questionModel`, `generatedAt`, `warnings`, `chunks`, `derivedQuestions`
and the derivation record — with no version anywhere.

The audit has nonetheless **already changed shape**. Two forms have been observed:

| Form | Derivation fields | what `length` counts |
|---|---|---|
| A | `derivationPrompt`, `derivationRawOutputs[]`, `parsedItemCount` | whole-batch derivation attempts |
| B | `derivationCalls[]`, each with `outcome` + `finishReason` | one call per chunk |

Those two lengths are **different quantities**. A consumer that averages them, or that
treats one as the other, gets a wrong number with no signal that anything is amiss — on
one small unchanging site the same measurement reads 1 under form A and 8 under form B.

## Why a version field, and not just "detect it structurally"

The obvious workaround is to discriminate on which keys are present, and that does work.
What does **not** work is inferring the form from the release version, which is the
assumption a consumer is most likely to make:

- Released **0.1.5** emits form A.
- Released **0.1.6** emits form A.
- `main` at 0.1.6 contains no `derivationCalls` at all, so form A is the only shape it can write.
- Form B comes from the unmerged `feat/question-generation-per-chunk` branch, where per-chunk
  derivation replaces the whole-batch call.

So form B is real and produces artifacts today, but it belongs to **an unmerged branch, not to a
version range**. A consumer that wrote "form B for versions above 0.1.5" would be wrong about
0.1.6 and would silently mis-report every derivation metric for it. Worse, the shape will change
under some *released* version the moment that branch merges, with nothing in the file to signal
it. A version field on the audit removes the guess in both directions.

**n, including what disagrees:** two released versions observed (0.1.5 and 0.1.6), both form A;
form B observed only in artifacts produced by the branch above. Not established: that no released
version emits form B — only that neither released version tested does, and that `main` at 0.1.6
has no code path capable of it. The shape was confirmed identical under `--mock` and under a real
local model, so `--mock` is a valid cheap probe for it.

## Proposed fix

Add a version field to the audit written by every run — `auditSchemaVersion`, mirroring
`report.json`'s `schemaVersion` — and bump it whenever the derivation record changes
shape. Emitting it unconditionally lets a consumer branch on one integer instead of
sniffing keys, and makes an unrecognized value a loud failure rather than a silent
mis-measurement.

The field is worth adding even though structural detection is possible, for the same
reason `report.json` has one: the cost is a single integer, and the failure it prevents is
a wrong number that looks right.

## Reproduction

Run any evaluation and inspect the audit — no LLM access needed, since `--mock` writes the
same shape as a real model:

```
axo-eval run <url> --mock --questions 4 --pages 10 --ctx 4096 \
  --chunk-size 600 --max-chunks 3 --chunks-per-page 1 \
  --min-quote-chars 40 --grounding-chars 2400 --out ./run-a
```

Then compare the two files in `./run-a`: `report.json` has a `schemaVersion` key,
`questions-audit.json` has no version key of any kind.

## Related

- [D4] — introduced `EvalAudit` and the `questions-audit.json` sink; the shape has changed
  since, with no way for a reader to tell which one it has.
- [D16] — proposes recording a derived-question-set hash in `EvalAudit`; that is another
  additive audit change, and exactly the kind that would benefit from a version bump.
