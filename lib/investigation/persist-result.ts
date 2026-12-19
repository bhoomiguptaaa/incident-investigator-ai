import type { Repository } from "@/lib/db/repository";
import type { InvestigationResult } from "@/lib/investigation/pipeline";
import type { InvestigationApiResponse } from "@/lib/investigation/stream-events";
import type { EvidenceCatalogItem } from "@/lib/gemini/types";
import type { Evidence } from "@/lib/types";

function catalogKey(sourceType: string, sourceId: string): string {
  return `${sourceType}:${sourceId}`;
}

/**
 * Copies the human-readable summary (and similarity, when present) from the
 * in-memory evidence catalog onto each Evidence row before it is persisted,
 * so a page reload can show the same evidence detail as the original run.
 */
export function withEvidenceDetail(evidence: Evidence[], catalog: EvidenceCatalogItem[]): Evidence[] {
  const catalogByKey = new Map<string, EvidenceCatalogItem>();
  for (const item of catalog) {
    catalogByKey.set(catalogKey(item.sourceType, item.sourceId), item);
  }
  return evidence.map((item) => {
    const catalogItem = catalogByKey.get(catalogKey(item.sourceType, item.sourceId));
    if (!catalogItem) return item;
    return {
      ...item,
      summary: catalogItem.summary,
      ...(typeof catalogItem.similarity === "number" ? { similarity: catalogItem.similarity } : {}),
    };
  });
}

export function investigationResultToResponse(result: InvestigationResult): InvestigationApiResponse {
  return {
    analysisRun: result.analysisRun,
    predictions: result.predictions,
    evidence: result.evidence,
    recommendations: result.recommendations,
    evidenceCatalog: result.evidenceCatalog,
    finalRootCause: result.predictions[0]?.rootCause ?? "unknown",
    ...(result.fallbackReason ? { fallbackReason: result.fallbackReason } : {}),
  };
}

/** Saves the run, predictions, evidence, and recommendations; returns the API response shape. */
export async function persistInvestigationResult(
  repository: Repository,
  result: InvestigationResult,
): Promise<InvestigationApiResponse> {
  const evidenceWithDetail = withEvidenceDetail(result.evidence, result.evidenceCatalog);
  await repository.saveAnalysisRun(result.analysisRun);
  await repository.savePredictions(result.predictions);
  await Promise.all([
    repository.saveEvidence(evidenceWithDetail),
    repository.saveRecommendations(result.recommendations),
  ]);
  return investigationResultToResponse({ ...result, evidence: evidenceWithDetail });
}
