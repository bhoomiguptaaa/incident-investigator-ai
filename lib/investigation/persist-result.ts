import type { Repository } from "@/lib/db/repository";
import type { InvestigationResult } from "@/lib/investigation/pipeline";
import type { InvestigationApiResponse } from "@/lib/investigation/stream-events";

export function investigationResultToResponse(result: InvestigationResult): InvestigationApiResponse {
  return {
    analysisRun: result.analysisRun,
    predictions: result.predictions,
    evidence: result.evidence,
    recommendations: result.recommendations,
    evidenceCatalog: result.evidenceCatalog,
    finalRootCause: result.predictions[0]?.rootCause ?? "unknown",
  };
}

/** Saves the run, predictions, evidence, and recommendations; returns the API response shape. */
export async function persistInvestigationResult(
  repository: Repository,
  result: InvestigationResult,
): Promise<InvestigationApiResponse> {
  await repository.saveAnalysisRun(result.analysisRun);
  await repository.savePredictions(result.predictions);
  await Promise.all([repository.saveEvidence(result.evidence), repository.saveRecommendations(result.recommendations)]);
  return investigationResultToResponse(result);
}
