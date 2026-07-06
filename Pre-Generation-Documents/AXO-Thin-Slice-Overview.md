# Thin Slice: Agent Answer Accuracy Eval — Demand Validation Overview

**Purpose of this document:** define exactly what gets built, what it deliberately excludes, how it validates demand for the AXO platform thesis, and what "it worked" vs. "it didn't" looks like — before any platform infrastructure gets built.

---

## 1. The one-sentence pitch

**A tool that measures how accurately AI models (ChatGPT, Claude, Perplexity, coding agents) answer real questions about a product's docs — cold vs. grounded in the site's own llms.txt — and shows the maintainer exactly what the models get wrong.**

## 2. Why this slice, specifically

| Requirement | How this slice satisfies it |
|---|---|
| Must NOT be already commoditized | llms.txt *generation* is saturated (Mintlify, Fern, GitBook, ReadMe, Firecrawl, a dozen free generators). *Measuring whether grounding actually improves answer accuracy* is not — nobody productizes the cold-vs-grounded test the spec author himself recommends. |
| Must map to a real, felt pain | Vercel reports ~10% of new signups now come from ChatGPT. "Agents are telling developers wrong things about our product" is a revenue problem for devtool/OSS teams, not a curiosity. |
| Must map to your actual differentiated skill | You built a closed-loop LLM eval system end-to-end at TCS. This is the same shape of problem, scoped down. |
| Must validate the platform thesis cheaply | If accuracy is genuinely poor and grounding genuinely helps, that's real evidence agent-readiness is a felt, fixable pain — the core bet behind AXO. If nobody cares, you've learned that for the cost of two weeks, not two years. |
| Must be buildable in ~1-2 weeks | CLI + GitHub Action, cheap models, no infra, no connectors, no billing. |

## 3. What gets built (in scope)

1. **Question derivation** — point at a docs source (URL, sitemap, or repo `/docs`); auto-generate a set of realistic developer questions from the content (auth, rate limits, config, "does it support X").
2. **Dual-condition run** — ask each question to one or more models twice: **cold** (no context) and **grounded** (with the site's `llms.txt`/`llms-full.txt` in context).
3. **LLM-as-judge grading** — score each answer for correctness/completeness/hallucination against the actual source passage.
4. **Report output, three parts:**
   - Agent Answer Accuracy score (cold and grounded)
   - Cold-vs-grounded diff — the empirical answer to "does llms.txt even help"
   - A list of specific errors agents make, each with the correct source passage — the shareable part
5. **Three surfaces:**
   - **Web playground** (free, no install) — paste a URL, get the report. Primary viral object; embeddable "Agent Answer Accuracy" badge.
   - **CLI + GitHub Action** (`npx`/`uvx`/`pip`) — re-checks accuracy in CI as docs change.
   - **Public leaderboard** — you run the eval against 30-50 known devtools/OSS libraries and publish a ranked "State of Agent Answer Accuracy" report.

## 4. What's explicitly out of scope

- Generating llms.txt (leave that to Mintlify/Firecrawl/plugins — solved problem)
- Enterprise connectors, OAuth, multi-tenant billing, edge hosting — none of the platform infra
- Citation-share / "will this get you cited more" claims — unprovable, don't promise it
- OKF or EntityMap generation/validation — separate, later validation if this wedge lands
- Any persistent hosted service beyond the free playground — no accounts, no data retention story to build yet

## 5. Distribution plan (condensed)

| Channel | Role | Sequence |
|---|---|---|
| Public leaderboard post | Growth engine + content + warm intro list | Build first, launch with this |
| Direct outreach to evaluated companies | Highest-leverage — "here's what agents get wrong about you, free" | Immediately after leaderboard |
| Web playground | Top-of-funnel, shareable report as viral object | Live day one |
| CLI + GitHub Action | Recurring engagement, embeds in real workflows | Ship alongside playground |
| Show HN, dev newsletters (TLDR, Console.dev, Changelog), AI-eng Discords/Slacks | Awareness | After leaderboard has traction |

Audience = devtool DevRel/docs teams, OSS maintainers, agent-forward eng leads — deliberately the same population as the eventual AXO buyer.

## 6. Signal to watch for (success vs. failure)

**Real demand looks like:**
- Maintainers running it repeatedly / wiring it into CI unprompted
- Inbound "can you also check X" or "can this cover our internal docs" requests
- Companies replying to outreach wanting to discuss further, not just thanking you
- Leaderboard entries getting organic shares/citations from people who aren't you

**Weak/false signal:**
- Stars or upvotes with no second run
- Polite "cool tool" replies with no follow-up ask
- Traffic to the playground with near-zero CLI/Action adoption

**Decision rule:** if you see real demand signal within ~4-6 weeks of launch, that's your green light to invest further (and a natural entry point into the buyer conversations you still need). If it's weak signal only, you've validated the concern cheaply and can redirect before committing real capital.

## 7. Rough timeline

| Week | Milestone |
|---|---|
| 1 | Question-derivation + dual-condition runner + judge prompts working end-to-end on 2-3 test sites |
| 2 | Web playground + CLI + GitHub Action packaged; report format finalized |
| 3 | Run leaderboard batch (30-50 sites), write up findings |
| 4 | Launch (leaderboard post + outreach + Show HN); begin tracking signal |
| 5-6 | Monitor adoption signal; decide next step per Section 6 |

---

*This is deliberately the smallest thing that tests the real question — not "can we build agent-native infra" (already answered: yes) but "does anyone care enough about agent-answer accuracy to act on it" (unanswered, and the only thing that matters right now).*
