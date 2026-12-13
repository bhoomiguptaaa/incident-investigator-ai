import { describe, it, expect } from "vitest";
import { formatEvaluationMarkdown } from "@/lib/evaluation/markdown";
import type { EvaluationReport } from "@/lib/evaluation/report";

const sampleSummary = {
  caseCount: 16,
  top1Accuracy: 0.75,
  top3Accuracy: 0.9375,
  top1TieRate: 0,
  evidenceRecallAt5: 0.25,
  citedEvidenceRecall: 0.5,
  unsupportedEvidenceRate: 0,
  latencyP50Ms: 1200,
  latencyP95Ms: 2400,
  averageRequestsPerInvestigation: 7,
  averagePromptTokensPerInvestigation: 5000,
  averageCompletionTokensPerInvestigation: 400,
  averageThinkingTokensPerInvestigation: 300,
  averageTotalTokensPerInvestigation: 5700,
  estimatedCostPerInvestigationUsd: 0.006375,
  totalEstimatedCostUsd: 0.102,
  failureRate: 0,
};

describe("formatEvaluationMarkdown", () => {
  it("renders model comparisons, token breakdowns, ablations, per-case outcomes, and notes", () => {
    const report: EvaluationReport = {
      generatedAt: "2026-12-14T00:00:00.000Z",
      model: "gemini-3.6-flash",
      embeddingModel: "gemini-embedding-001",
      datasetSize: 56,
      splitCounts: { dev: 32, validation: 8, test: 16 },
      primary: sampleSummary,
      benchmarks: [
        {
          id: "heuristic-baseline",
          label: "Heuristic Baseline",
          kind: "heuristic",
          model: "heuristic-baseline",
          embeddingModel: null,
          summary: {
            ...sampleSummary,
            top1Accuracy: 0.25,
            averagePromptTokensPerInvestigation: 0,
            averageCompletionTokensPerInvestigation: 0,
            averageThinkingTokensPerInvestigation: 0,
            averageTotalTokensPerInvestigation: 0,
            estimatedCostPerInvestigationUsd: 0,
            totalEstimatedCostUsd: 0,
          },
          rateLimitRetries: 0,
          caseResults: [
            {
              incidentId: "INC-0002",
              faultTruth: "db_connection_pool_exhaustion",
              predictedTop1: "dependency_timeout",
              predictedTop3: ["dependency_timeout", "memory_leak", "worker_backlog"],
              top1Correct: false,
              top3Correct: false,
              latencyMs: 0,
              totalTokens: 0,
              estimatedCostUsd: 0,
              failed: false,
            },
          ],
        },
        {
          id: "gemini-3.6-flash",
          label: "gemini-3.6-flash",
          kind: "llm",
          model: "gemini-3.6-flash",
          resolvedModelVersions: ["gemini-3.6-flash"],
          embeddingModel: "gemini-embedding-001",
          summary: sampleSummary,
          rateLimitRetries: 2,
          pricingNote: "Introductory rate",
          caseResults: [
            {
              incidentId: "INC-0002",
              faultTruth: "db_connection_pool_exhaustion",
              predictedTop1: "db_connection_pool_exhaustion",
              predictedTop3: ["db_connection_pool_exhaustion"],
              top1Correct: true,
              top3Correct: true,
              latencyMs: 1200,
              totalTokens: 5700,
              estimatedCostUsd: 0.006375,
              failed: false,
            },
          ],
        },
      ],
      ablations: {
        a_retrieval_vs_no_retrieval: { withRetrieval: sampleSummary, withoutRetrieval: { ...sampleSummary, top1Accuracy: 0.5 } },
        b_history_vs_no_history: { withHistory: sampleSummary, withoutHistory: sampleSummary },
        c_ranking_score_vs_model_score: { rankingScoreTop1Accuracy: 0.75, modelScoreTop1Accuracy: 0.6875 },
        d_vector_only_vs_hybrid_retrieval: { vectorOnlyTop1RunbookMatchRate: 0.5, hybridTop1RunbookMatchRate: 0.75 },
      },
      notes: ["Sample note"],
    };

    const md = formatEvaluationMarkdown(report);
    expect(md).toContain("# Incident Investigator Evaluation Benchmark");
    expect(md).toContain("Heuristic Baseline");
    expect(md).toContain("gemini-3.6-flash");
    expect(md).toContain("75.0%");
    expect(md).toContain("$0.00637");
    expect(md).toContain("INC-0002");
    expect(md).toContain("Sample note");
  });
});
