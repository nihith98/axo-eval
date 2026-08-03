/** Deictic phrases a docs question uses instead of naming the product (D12). */
const DEICTIC =
  /\bthe (API|Dashboard|platform|service|product|SDK|CLI|library|docs|documentation|app|console)\b/i;

/**
 * Ensure a question names the product (D12). A question like "How do I use the
 * API?" leaves the cold condition guessing the subject and unfairly inflates the
 * grounding delta. When the product isn't already named, rewrite the first
 * deictic phrase ("the API" → "Stripe's API"); if there's nothing safe to
 * rewrite, leave it unchanged.
 */
export function qualifyQuestion(question: string, productName?: string): string {
  const name = productName?.trim();
  if (!name) return question;
  if (question.toLowerCase().includes(name.toLowerCase())) return question;
  return question.replace(DEICTIC, `${name}'s $1`);
}

/**
 * Derive a clean product name from a docs page title (D12): take the part
 * before a separator and drop generic "Documentation"/"Docs"-style suffixes,
 * so "Stripe Documentation" and "Stripe | Payments" both yield "Stripe".
 */
export function productNameFromTitle(title?: string): string | undefined {
  if (!title) return undefined;
  const cleaned = title
    .split(/\s[|–—:]\s/)[0]
    .replace(/\b(documentation|docs|developer docs|api reference|reference|help center|guides?)\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned || undefined;
}

/** Common docs subdomains that aren't the product name. */
const HOST_STOPWORDS = new Set(['www', 'docs', 'developer', 'developers', 'api', 'help', 'support', 'learn', 'app']);

/**
 * Fallback product name from the URL host when no title was extracted (D15).
 * The docs root is often JS-heavy and skipped, leaving `siteTitle` undefined and
 * D12 inactive; the hostname still carries the product ("docs.stripe.com" →
 * "Stripe"). Takes the last non-stopword label before the TLD and capitalizes it.
 */
export function productNameFromHost(url: string): string | undefined {
  let host: string;
  try {
    host = new URL(url).hostname;
  } catch {
    return undefined;
  }
  const labels = host.split('.').filter(Boolean).slice(0, -1); // drop the TLD
  const meaningful = labels.filter((l) => !HOST_STOPWORDS.has(l.toLowerCase()));
  const name = meaningful[meaningful.length - 1];
  return name ? name.charAt(0).toUpperCase() + name.slice(1) : undefined;
}
