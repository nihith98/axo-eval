# D15 — D12 product-naming is inactive when the site title isn't extracted

- **Status:** fixed (pending release)
- **Severity:** low (cold condition slightly less fair than intended; runs still succeed)
- **Area:** `packages/core` — `pipeline/questions.ts`, `index.ts`
- **Reported:** 2026-07-24 — found by the 0.1.4 matrix (docs.stripe.com had no extracted title)
- **Fixed in:** 0.1.4 (pending)

## Symptom
D12 is supposed to make every question name the product so the cold condition isn't handicapped. On
docs.stripe.com the derived questions still used bare "the API"/"the Dashboard" except where the
chunk text itself mentioned Stripe — D12's product-naming rule and `qualifyQuestion` rewrite never
engaged.

## Root cause
`productName` was sourced only from `ingested.siteTitle`. The Stripe docs root is JS-heavy and was
skipped during ingest ("too little extractable text"), so `siteTitle` was `undefined` →
`productNameFromTitle(undefined)` → `undefined` → D12 inactive. Many docs sites share this shape
(SPA landing page, content on sub-pages).

## Fix (0.1.4)
New `productNameFromHost(url)` derives the product from the hostname — drops the TLD and common docs
subdomains (`www`, `docs`, `developer`, `api`, …), takes the last remaining label, capitalizes it
("docs.stripe.com" → "Stripe", "developer.acme.com" → "Acme"). `index.ts` uses it as a fallback:
`productNameFromTitle(siteTitle) ?? productNameFromHost(url)`. Covered by `test/questions.test.ts`.

Note: the 0.1.4 matrix ran before this fix, so its cold scores understate D12; a re-run would likely
lift cold accuracy further.

## Related
- [D12] — this makes D12 reliably effective rather than dependent on title extraction.
