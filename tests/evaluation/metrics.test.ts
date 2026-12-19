import { describe, it, expect } from "vitest";
import {
  computeConfidenceInterval95,
  computeEvaluationSummary,
  computeMultiSeedSummary,
  type EvaluationCase,
} from "@/lib/evaluation/metrics";

function baseCase(overrides: Partial<EvaluationCase> = {}): EvaluationCase {
  return {
    incidentId: "INC-1",
    faultTruth: "db_connection_pool_exhaustion",
    predictedRootCauses: ["db_connection_pool_exhaustion"],
    expectedEvidenceTags: ["connection_timeout"],
    evidenceCatalogSummaries: ["connection timeout waiting for pool"],
    citedEvidenceCount: 2,
    unsupportedCitationCount: 0,
    latencyMs: 100,
    requestCount: 4,
    failed: false,
    hadTopRankTie: false,
    ...overrides,
  };
}

describe("computeEvaluationSummary", () => {
  it("returns all-zero defaults for an empty case list", () => {
    const summary = computeEvaluationSummary([]);
    expect(summary.caseCount).toBe(0);
    expect(summary.top1Accuracy).toBe(0);
  });

  it("computes top1 and top3 accuracy correctly", () => {
    const cases: EvaluationCase[] = [
      baseCase({ predictedRootCauses: ["db_connection_pool_exhaustion", "db_slow_query"] }),
      baseCase({ faultTruth: "cpu_spike", predictedRootCauses: ["db_slow_query", "cpu_spike", "memory_leak"] }),
      baseCase({ faultTruth: "memory_leak", predictedRootCauses: ["db_slow_query"] }),
    ];
    const summary = computeEvaluationSummary(cases);
    expect(summary.top1Accuracy).toBeCloseTo(1 / 3, 10);
    expect(summary.top3Accuracy).toBeCloseTo(2 / 3, 10);
  });

  it("treats a failed case as incorrect for both accuracy metrics even if predictions would match", () => {
    const summary = computeEvaluationSummary([baseCase({ failed: true })]);
    expect(summary.top1Accuracy).toBe(0);
    expect(summary.top3Accuracy).toBe(0);
  });

  it("computes evidence recall@5 by matching expected tags against catalog summaries", () => {
    const summary = computeEvaluationSummary([
      baseCase({
        expectedEvidenceTags: ["connection_timeout", "worker_retry"],
        evidenceCatalogSummaries: ["connection timeout waiting for pool"],
      }),
    ]);
    expect(summary.evidenceRecallAt5).toBeCloseTo(0.5, 10);
  });

  it("skips cases with no expected evidence tags from the recall average", () => {
    const summary = computeEvaluationSummary([baseCase({ expectedEvidenceTags: [] })]);
    expect(summary.evidenceRecallAt5).toBe(0);
  });

  it("computes unsupported evidence rate across all cited + unsupported citations", () => {
    const summary = computeEvaluationSummary([
      baseCase({ citedEvidenceCount: 3, unsupportedCitationCount: 1 }),
      baseCase({ citedEvidenceCount: 4, unsupportedCitationCount: 2 }),
    ]);
    expect(summary.unsupportedEvidenceRate).toBeCloseTo(3 / 10, 10);
  });

  it("computes latency percentiles and average request count", () => {
    const cases = [10, 20, 30, 40, 100].map((latencyMs) => baseCase({ latencyMs, requestCount: 5 }));
    const summary = computeEvaluationSummary(cases);
    expect(summary.latencyP50Ms).toBe(30);
    expect(summary.latencyP95Ms).toBe(100);
    expect(summary.averageRequestsPerInvestigation).toBe(5);
  });

  it("computes failure rate", () => {
    const summary = computeEvaluationSummary([baseCase({ failed: true }), baseCase({ failed: false })]);
    expect(summary.failureRate).toBe(0.5);
  });

  it("computes top1TieRate over non-failed cases only", () => {
    const summary = computeEvaluationSummary([
      baseCase({ hadTopRankTie: true }),
      baseCase({ hadTopRankTie: false }),
      baseCase({ hadTopRankTie: true, failed: true }),
    ]);
    expect(summary.top1TieRate).toBeCloseTo(0.5, 10);
  });

  it("computes average token counts, estimated cost per investigation, and cited evidence recall", () => {
    const summary = computeEvaluationSummary([
      baseCase({
        expectedEvidenceTags: ["connection_timeout", "worker_retry"],
        citedEvidenceSummaries: ["payment-service: connection timeout waiting for pool"],
        promptTokens: 1000,
        completionTokens: 100,
        thinkingTokens: 50,
        totalTokens: 1150,
        estimatedCostUsd: 0.002,
      }),
      baseCase({
        expectedEvidenceTags: ["connection_timeout"],
        citedEvidenceSummaries: ["payment-service: connection timeout waiting for pool"],
        promptTokens: 3000,
        completionTokens: 300,
        thinkingTokens: 150,
        totalTokens: 3450,
        estimatedCostUsd: 0.006,
      }),
    ]);

    expect(summary.citedEvidenceRecall).toBeCloseTo(0.75, 10);
    expect(summary.averagePromptTokensPerInvestigation).toBe(2000);
    expect(summary.averageCompletionTokensPerInvestigation).toBe(200);
    expect(summary.averageThinkingTokensPerInvestigation).toBe(100);
    expect(summary.averageTotalTokensPerInvestigation).toBe(2300);
    expect(summary.estimatedCostPerInvestigationUsd).toBeCloseTo(0.004, 10);
    expect(summary.totalEstimatedCostUsd).toBeCloseTo(0.008, 10);
  });
});

describe("computeConfidenceInterval95", () => {
  it("returns zeros for an empty sample", () => {
    expect(computeConfidenceInterval95([])).toEqual({ mean: 0, lower: 0, upper: 0, halfWidth: 0, n: 0 });
  });

  it("returns a zero-width interval for a single value", () => {
    expect(computeConfidenceInterval95([0.75])).toEqual({ mean: 0.75, lower: 0.75, upper: 0.75, halfWidth: 0, n: 1 });
  });

  it("uses Student's t critical value for small samples", () => {
    // [0, 1, 1] -> mean 2/3, sample sd 1/sqrt(3), se 1/3, t(0.975, df=2)=4.303
    const ci = computeConfidenceInterval95([0, 1, 1]);
    expect(ci.mean).toBeCloseTo(2 / 3, 10);
    expect(ci.halfWidth).toBeCloseTo(4.303 / 3, 6);
    expect(ci.lower).toBeCloseTo(2 / 3 - 4.303 / 3, 6);
    expect(ci.upper).toBeCloseTo(2 / 3 + 4.303 / 3, 6);
    expect(ci.n).toBe(3);
  });
});

describe("computeMultiSeedSummary", () => {
  it("handles a single seed edge case (n=1, zero-width CI)", () => {
    const summary = computeMultiSeedSummary([
      { seed: 1, cases: [baseCase({ predictedRootCauses: ["db_connection_pool_exhaustion"] })] },
    ]);
    expect(summary.seedCount).toBe(1);
    expect(summary.seeds).toEqual([1]);
    expect(summary.metrics.top1Accuracy).toEqual({ mean: 1, lower: 1, upper: 1, halfWidth: 0, n: 1 });
    expect(summary.pooled.caseCount).toBe(1);
  });

  it("aggregates per-seed means with a 95% CI and clamps proportions to [0,1]", () => {
    const summary = computeMultiSeedSummary([
      { seed: 1, cases: [baseCase({ predictedRootCauses: ["db_connection_pool_exhaustion"] })] },
      { seed: 2, cases: [baseCase({ predictedRootCauses: ["cpu_spike"] })] },
      { seed: 3, cases: [baseCase({ predictedRootCauses: ["db_connection_pool_exhaustion"] })] },
    ]);
    expect(summary.seedCount).toBe(3);
    expect(summary.seeds).toEqual([1, 2, 3]);
    expect(summary.metrics.top1Accuracy.mean).toBeCloseTo(2 / 3, 10);
    expect(summary.metrics.top1Accuracy.lower).toBeGreaterThanOrEqual(0);
    expect(summary.metrics.top1Accuracy.upper).toBeLessThanOrEqual(1);
    expect(summary.metrics.top1Accuracy.lower).toBeLessThan(summary.metrics.top1Accuracy.mean);
    expect(summary.metrics.top1Accuracy.upper).toBeGreaterThan(summary.metrics.top1Accuracy.mean);
    expect(summary.pooled.caseCount).toBe(3);
  });
});
