import { evidenceTagMatches } from "@/lib/evaluation/evidence-tags";

export interface EvaluationCase {
  incidentId: string;
  faultTruth: string;
  predictedRootCauses: string[];
  expectedEvidenceTags: string[];
  evidenceCatalogSummaries: string[];
  citedEvidenceSummaries?: string[];
  citedEvidenceCount: number;
  unsupportedCitationCount: number;
  latencyMs: number;
  requestCount: number;
  failed: boolean;
  /**
   * Whether the top-ranked candidate's rankingScore exactly tied with
   * another candidate's rankingScore for this case. When true, which
   * candidate ended up ranked first was decided by the pipeline's
   * deterministic tiebreak (modelScore, then rootCause alphabetically)
   * rather than by the ranking score itself -- see top1TieRate below.
   */
  hadTopRankTie: boolean;
  promptTokens?: number;
  completionTokens?: number;
  thinkingTokens?: number;
  totalTokens?: number;
  estimatedCostUsd?: number;
}

export interface EvaluationSummary {
  caseCount: number;
  top1Accuracy: number;
  top3Accuracy: number;
  /**
   * Fraction of cases where the top-ranked candidate's rankingScore was
   * tied with another candidate's. Read alongside top1Accuracy: a high tie
   * rate means the ranking score doesn't have enough dynamic range to
   * separate candidates on its own, and top1 outcomes for tied cases are
   * decided by the deterministic tiebreak rather than by the score.
   */
  top1TieRate: number;
  evidenceRecallAt5: number;
  citedEvidenceRecall: number;
  unsupportedEvidenceRate: number;
  latencyP50Ms: number;
  latencyP95Ms: number;
  averageRequestsPerInvestigation: number;
  averagePromptTokensPerInvestigation: number;
  averageCompletionTokensPerInvestigation: number;
  averageThinkingTokensPerInvestigation: number;
  averageTotalTokensPerInvestigation: number;
  estimatedCostPerInvestigationUsd: number;
  totalEstimatedCostUsd: number;
  failureRate: number;
}

function percentile(sortedValues: number[], p: number): number {
  if (sortedValues.length === 0) return 0;
  const index = Math.min(sortedValues.length - 1, Math.ceil(p * sortedValues.length) - 1);
  return sortedValues[Math.max(0, index)] ?? 0;
}

function average(values: number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((sum, v) => sum + v, 0) / values.length;
}

export function computeEvaluationSummary(cases: EvaluationCase[]): EvaluationSummary {
  const caseCount = cases.length;
  if (caseCount === 0) {
    return {
      caseCount: 0,
      top1Accuracy: 0,
      top3Accuracy: 0,
      top1TieRate: 0,
      evidenceRecallAt5: 0,
      citedEvidenceRecall: 0,
      unsupportedEvidenceRate: 0,
      latencyP50Ms: 0,
      latencyP95Ms: 0,
      averageRequestsPerInvestigation: 0,
      averagePromptTokensPerInvestigation: 0,
      averageCompletionTokensPerInvestigation: 0,
      averageThinkingTokensPerInvestigation: 0,
      averageTotalTokensPerInvestigation: 0,
      estimatedCostPerInvestigationUsd: 0,
      totalEstimatedCostUsd: 0,
      failureRate: 0,
    };
  }

  const top1Correct = cases.filter((c) => !c.failed && c.predictedRootCauses[0] === c.faultTruth).length;
  const top3Correct = cases.filter((c) => !c.failed && c.predictedRootCauses.slice(0, 3).includes(c.faultTruth)).length;
  const tiedCases = cases.filter((c) => !c.failed && c.hadTopRankTie).length;
  const nonFailedCount = cases.filter((c) => !c.failed).length;

  const recallScores = cases
    .filter((c) => c.expectedEvidenceTags.length > 0)
    .map((c) => {
      const matched = c.expectedEvidenceTags.filter((tag) =>
        c.evidenceCatalogSummaries.some((summary) => evidenceTagMatches(tag, summary)),
      );
      return matched.length / c.expectedEvidenceTags.length;
    });

  const citedRecallScores = cases
    .filter((c) => c.expectedEvidenceTags.length > 0)
    .map((c) => {
      const cited = c.citedEvidenceSummaries ?? [];
      const matched = c.expectedEvidenceTags.filter((tag) => cited.some((summary) => evidenceTagMatches(tag, summary)));
      return matched.length / c.expectedEvidenceTags.length;
    });

  const totalCited = cases.reduce((sum, c) => sum + c.citedEvidenceCount, 0);
  const totalUnsupported = cases.reduce((sum, c) => sum + c.unsupportedCitationCount, 0);
  const totalCitationAttempts = totalCited + totalUnsupported;

  const sortedLatencies = cases.map((c) => c.latencyMs).sort((a, b) => a - b);
  const totalEstimatedCostUsd = cases.reduce((sum, c) => sum + (c.estimatedCostUsd ?? 0), 0);

  return {
    caseCount,
    top1Accuracy: top1Correct / caseCount,
    top3Accuracy: top3Correct / caseCount,
    top1TieRate: nonFailedCount === 0 ? 0 : tiedCases / nonFailedCount,
    evidenceRecallAt5: average(recallScores),
    citedEvidenceRecall: average(citedRecallScores),
    unsupportedEvidenceRate: totalCitationAttempts === 0 ? 0 : totalUnsupported / totalCitationAttempts,
    latencyP50Ms: percentile(sortedLatencies, 0.5),
    latencyP95Ms: percentile(sortedLatencies, 0.95),
    averageRequestsPerInvestigation: average(cases.map((c) => c.requestCount)),
    averagePromptTokensPerInvestigation: average(cases.map((c) => c.promptTokens ?? 0)),
    averageCompletionTokensPerInvestigation: average(cases.map((c) => c.completionTokens ?? 0)),
    averageThinkingTokensPerInvestigation: average(cases.map((c) => c.thinkingTokens ?? 0)),
    averageTotalTokensPerInvestigation: average(cases.map((c) => c.totalTokens ?? 0)),
    estimatedCostPerInvestigationUsd: totalEstimatedCostUsd / caseCount,
    totalEstimatedCostUsd,
    failureRate: cases.filter((c) => c.failed).length / caseCount,
  };
}
