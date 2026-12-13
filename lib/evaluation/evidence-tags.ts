// Requires ALL significant (>2 char) words of a tag to appear in the
// summary (with narrow morphological/domain variants per keyword), not just
// a majority. A majority threshold let single common words decide the match
// on their own -- e.g. "db_pool_at_limit" needs only "pool" OR "limit" to
// match at 1-of-2 rounded up, so a summary mentioning an unrelated "pool"
// would count as a hit. Narrow morphological/domain variants allow real
// phrasing differences ("increasing" vs "increase", "growing" vs "growth",
// "out of memory" vs "oom", "redis" vs "cache") while still requiring every
// concept in the tag to match within the same evidence summary.
const KEYWORD_VARIANTS: Record<string, string[]> = {
  cache: ["cache", "redis"],
  change: ["change", "jump", "jumps", "transition"],
  climb: ["climb", "climbs", "climbing", "trending upward", "accumulates"],
  delay: ["delay", "delayed", "delays"],
  downstream: ["downstream", "upstream", "checkout-service", "checkout"],
  error: ["error", "refused", "failed", "failing", "timeout"],
  growth: ["growth", "grow", "grows", "growing", "increase", "increasing", "climb", "climbs", "climbing"],
  increase: ["increase", "increasing", "increased", "elevated", "climb", "climbs", "climbing", "grow", "grows", "growing", "growth", "rise", "rises", "rising"],
  oom: ["oom", "out of memory"],
  retry: ["retry", "retrying", "retries"],
  spike: ["spike", "spikes", "spiking", "elevated"],
  step: ["step", "jump", "jumps", "immediately"],
};

export function evidenceTagMatches(tag: string, summary: string): boolean {
  const keywords = tag
    .split("_")
    .map((word) => word.toLowerCase())
    .filter((word) => word.length > 2);
  if (keywords.length === 0) return false;

  const lowerSummary = summary.toLowerCase();
  return keywords.every((keyword) => {
    const variants = KEYWORD_VARIANTS[keyword] ?? [keyword];
    return variants.some((variant) => lowerSummary.includes(variant));
  });
}
