# I7 — Multi-part questions (answer split across chunks)

- **Status:** descoped
- **Priority:** medium
- **Area:** `packages/core` — `pipeline/questions.ts`, `pipeline/grounding.ts`, `pipeline/judge.ts`
- **Reported:** 2026-07-25 — Stripe docs testing session (`IMPROVEMENTS.md` §2)
- **Shipped in:** —

## Finding
"Multi part questions to which answers are present in different chunks."

## Analysis
Two existing single-chunk assumptions block this:

1. `grounding.ts`'s `navigated-retrieval` mode maps **one question to one page**, windowed
   (`windowAround`) around a **single** `sourcePassage`. A multi-part question's answer spanning
   two chunks — possibly two different pages — has no natural single window to center on.
2. `questions.ts` attributes a question to the chunk **containing its quote** via a content match
   (`chunks.find(c => normalize(c.text).includes(normalize(quote)))`). A quote spanning two chunks
   matches none, so attribution falls back to the model's *claimed* `chunkIndex` — which the
   existing code comments note models "frequently misnumber." The judge would then see a KEY
   PASSAGE containing text absent from its SOURCE EXCERPT, most likely return `unanswerable`, and
   the question would silently score nothing — contributing zero signal despite deriving cleanly.

Building this properly needs `DerivedQuestion.sourcePassages: string[]` (plural) with matching
multi-URL threading through derivation, grounding-window selection (union or multi-window instead
of one `windowAround` call), and a judge prompt that can show multiple KEY PASSAGE blocks. That's
a bigger change than [I3], [I4], and [I8] combined.

## Why this wasn't built this pass
Explicitly descoped rather than attempted with a shortcut (e.g. concatenating two chunks' text into
one `sourcePassage`) — a shortcut here would fail silently in exactly the way described above,
which is worse than not shipping it.

## Proposed next step
Design `sourcePassages[]` / `sourceUrls[]` on `DerivedQuestion`, teach `planGrounding` to
union-window multiple source pages for one question, and extend `judgePrompt` to present multiple
KEY PASSAGE blocks instead of one.

## Related
- [I3] — the category system this was originally scoped as a fourth category alongside.
