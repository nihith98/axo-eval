---
name: axo-triage-backlog
description: Use at the start of an axo-eval work session to decide what to build or fix next — triage the backlog, rank the pending IMPROVEMENTS.md / DEFECTS.md items against the project's goals, and recommend the next item with a comparative justification. Triggers on "what should I build next", "what's next", "triage the backlog", "pick the next item", "review improvements/defects".
---

# axo-eval — backlog triage & next-item recommendation

Answers *"what do I build this session, and why this over everything else in the queue?"*

The backlog is two index tables (`IMPROVEMENTS.md`, `DEFECTS.md`) plus one detail file per
item under `improvements/` and `defects/`. Reading all of them is 27 files. **Don't.**
`triage.mjs` does the deterministic retrieval — pending rows joined with their detail-file
metadata, plus repo commits that landed after the backlog was last edited. You do the ranking.

All paths below are relative to the repo root.

## 1. Run the driver

```bash
node .claude/skills/axo-triage-backlog/triage.mjs
```

Prints a markdown dossier: **Candidates** (one block per pending item — status, priority,
area, the proposed next step and why-deferred lifted from the detail file), **Drift**,
**Consistency problems**, and whether the goals doc is reachable. Roughly 100 lines.

Flags: `--json` for machine-readable output, `--all` to include closed rows (useful when
checking whether something was already fixed).

Verified output on `feat/question-generation-per-chunk`, 2026-07-30:

```
# axo-eval backlog triage dossier

8 candidate item(s) · 19 closed and hidden (`--all` to show)
...
### I8 — "One question per chunk" blocks a category mix *within* one topic
- **status** descoped · **priority** medium · **kind** improvement
- **area** `packages/core` — `pipeline/prompts.ts` (`questionPrompt`), `pipeline/questions.ts`
```

## 2. Read the drift section before you rank anything

This is the part that makes the recommendation correct instead of plausible. The dossier
reports the last commit that touched the backlog files and every commit since:

```
Backlog files last edited in dec601d (2026-07-26). 19 commit(s) on
`feat/question-generation-per-chunk` since then
```

Nineteen commits of unrecorded work means several candidates are **stale**: already done,
partly done, or newly cheap because a blocker was removed. Worked example — I8 says
"relaxing the cap touches D9 budget + dedup logic" and names its area as
`pipeline/prompts.ts` (`questionPrompt`) / `pipeline/questions.ts`. Since then, `10ec0d8`
added near-duplicate dropping (so the dedup half of that cost is paid), and `f03b4a3`
replaced `questionPrompt` with `singleQuestionPrompt` and `1156190` split `questions.ts`
into a `questions/` module (so the area field points at files that no longer exist). Both
the cost estimate and the scope in I8's write-up are wrong until reconciled.

Drift also invalidates *evidence*, not just cost estimates — check this for whatever you're
about to recommend. I11 rests on a 2026-07-25 observation of ~100% grounded accuracy, but
`1c13c81` and `f93bce5` were written *because* that number came from n=2 graded questions
with no caveat anywhere. Re-running I11 today measures something the original run couldn't.
An item whose finding predates the instrumentation that would have explained it needs its
proposed next step rewritten, not just re-run.

Commit subjects cite backlog IDs inconsistently (`ae1a918` does, `10ec0d8` doesn't), so the
driver does **not** try to auto-match. Read the subjects, then `git show <sha>` — the commit
**bodies** in this repo state the symptom and the n, which is what tells you whether an item
is affected; `--stat` alone won't. For each candidate, decide: still real / already shipped /
cheaper now / measuring something different now.

Also note the branch. Work in flight is not in the backlog either.

## 3. Load the direction — §4 is a filter, not a weight

The goals doc is deliberately off `main`:

```bash
git show origin/archive/pre-generation-docs:Pre-Generation-Documents/AXO-Thin-Slice-Overview.md
```

What you need from it:

- **§4 "What's explicitly out of scope"** — a **hard filter**. An item that lands here is not
  ranked low, it's dropped, and the recommendation says so. Same for the CLAUDE.md hard
  rules (no provider SDKs, mock mode works with zero keys, CI never calls live LLMs,
  `EvalReport` is a versioned contract renderers adapt to).
- **§7 timeline** — the near-term gate is *week 3: leaderboard batch across 30–50 sites →
  week 4: launch*. That's the horizon every item is scored against.
- **§6 signal** — what the launch is supposed to measure.

## 4. Rank with this rubric

Apply in order. The first three do most of the work.

1. **Hard filter.** Out-of-scope per §4, or violates a CLAUDE.md hard rule → drop, with the
   clause you dropped it under.
2. **Does it block running the leaderboard batch, or block *trusting its numbers*?** These
   rank highest and they rank in that order. A published leaderboard with inflated grounding
   deltas is worse than no leaderboard — it burns exactly the credibility §6's demand signal
   depends on. Anything that makes the headline number wrong or unexplainable beats a
   feature that makes the tool nicer.
3. **Validation items count as work.** I10 ("benchmark gemma vs. other models") and I11
   ("is the inflation Stripe-specific?") have no code deliverable and will lose to every
   feature under a feature-shaped rubric. That is backwards here: this repo is a *demand
   validation slice*, and an unverified fix is not evidence. When a shipped fix's generality
   is unconfirmed, running the check can outrank building the next fix.
4. **Blast radius / cost.** Touching `EvalReport`, mock mode, or the CI-no-live-LLM rule
   raises the price. Multiplying LLM calls per run (e.g. I6's `--judge-samples N`) conflicts
   with the cost guardrail — that's a real cost, not a footnote.
5. **Unblocked-ness.** Prefer items whose detail file names a concrete next step over ones
   whose write-up says "no design yet" (I2 self-declares as not actionable — believe it).
6. **Consistency problems from the dossier** are cheap correctness debt on the backlog
   itself. Fold them into the session, don't spend the top slot on them. Worked example (now
   resolved, kept for the shape): D7 read `fixed` in the index but `open` in
   `defects/D7-release-0.1.3.md` — 0.1.3 had shipped and the detail file was never updated.
   Both files have to change; fixing one leaves the check firing.

## 5. Output shape — the comparison is the deliverable

"Why this one" is only meaningful against the alternatives, so always produce:

- **Recommended: `<ID>` — one line on what shipping it means.**
  - *Why now* — the rubric rule it wins on (cite the §, not a vibe).
  - *Scope* — files/areas from the item's `area` field, plus what drift changed about it.
  - *Done looks like* — the observable check. For validation items, the run and the number.
- **Runner-up: `<ID>` — and the one sentence on why it loses.** Not optional. This is the
  question being asked.
- **Also considered:** one line each for the rest, including anything dropped by the §4
  filter and anything drift showed is already done.
- **Backlog hygiene:** consistency problems + drift commits that need backlog rows, as a
  short list to fold in.

Present the ranking before implementing. The user picks.

## Gotchas

- **The goals doc is not on this branch or on `main`.** It's on
  `archive/pre-generation-docs`, kept off `main` to keep the public file list focused. If
  `git show` fails, `git fetch origin archive/pre-generation-docs` first. The dossier's last
  section tells you which case you're in.
- **`--all` is how you check "was this already fixed?"** Closed rows are hidden by default,
  so a candidate that drift suggests is done won't have its history in the default view.
- **`descoped` ≠ rejected.** In this repo it means "clear next step, not attempted this
  pass" — those items are *pre-scoped* and often the cheapest thing on the board. `wontfix`
  is the rejection status and currently has no entries.
- **The two backlogs use different column names and different detail fields** —
  IMPROVEMENTS.md has Analysis/Resolution and detail files carry `Priority`; DEFECTS.md has
  Root cause/Fix and detail files carry `Severity`. The driver normalizes both; if you read
  the raw files, don't assume one schema.
- **Not every pending item is in these files.** Findings from a session may still be in the
  user's own untracked notes. The driver only reads what's tracked — ask the user whether
  anything from the last run hasn't been written up yet, rather than assuming the tracked
  backlog is complete.
- **Drift only sees the current branch.** The driver lists commits since the backlog was last
  edited *on `HEAD`*, so a clean Drift section is not proof there is no unrecorded work — an
  unmerged local branch is invisible to it. This has already bitten once: on 2026-08-03 the
  dossier reported "no commits since" while `feat/question-generation-per-chunk` sat 19 commits
  ahead, unpushed, holding work that five candidates depended on. Run `git branch -a
  --sort=-committerdate` and check anything unmerged before trusting a clean Drift section.
- **The dossier is retrieval, not judgment.** There is deliberately no score formula in
  `triage.mjs`. Don't add one — the ranking depends on project direction, which changes.

## Troubleshooting

| Symptom | Cause / fix |
|---|---|
| `Direction & goals source: **Not available locally.**` | The archive ref isn't fetched. `git fetch origin archive/pre-generation-docs`, then re-run. |
| Dossier shows 0 candidates | Everything is closed, or a status word outside the legend was used. Re-run with `--all` and check the Status column against the legend in the index file. |
| An item's detail block is missing `next step` | Its detail file has no `## Proposed next step` / `## Fix` / `## Analysis` heading. Open the file directly — the path is in the block. |
| A consistency problem you just fixed still shows | The check compares the index row's Status cell against the `- **Status:**` line in the detail file. Both have to be updated. |

## After the session

When the work lands, the loop closes by writing findings back: a new `I<n>`/`D<n>` detail
file plus a row at the **top** of the matching index table (conventions are at the bottom of
each index file). Re-running `triage.mjs` afterwards should show a clean Drift section —
that's the check that the write-up actually happened.
