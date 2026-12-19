import type { EvidenceCatalogItem } from "@/lib/gemini/types";
import type { Evidence } from "@/lib/types";

/**
 * Rebuilds the evidence catalog entries needed to display persisted
 * evidence detail. Evidence rows now carry the summary (and similarity
 * for document/incident evidence) captured at investigation time, so a
 * reload can show the same detail as the original run.
 */
export function buildEvidenceCatalogFromEvidence(evidence: Evidence[]): EvidenceCatalogItem[] {
  const seen = new Set<string>();
  const catalog: EvidenceCatalogItem[] = [];
  for (const item of evidence) {
    const key = `${item.sourceType}:${item.sourceId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const catalogItem: EvidenceCatalogItem = {
      id: key,
      sourceType: item.sourceType,
      sourceId: item.sourceId,
      summary: item.summary ?? "(evidence detail unavailable)",
    };
    if (typeof item.similarity === "number") {
      catalogItem.similarity = item.similarity;
    }
    catalog.push(catalogItem);
  }
  return catalog;
}
