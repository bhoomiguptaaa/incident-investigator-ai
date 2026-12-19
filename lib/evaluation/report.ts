import { readFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";

const evaluationSummarySchema = z.object({
  caseCount: z.number(),
  top1Accuracy: z.number(),
  top3Accuracy: z.number(),
  top1TieRate: z.number().optional(),
  evidenceRecallAt5: z.number(),
  citedEvidenceRecall: z.number().optional(),
  unsupportedEvidenceRate: z.number(),
  latencyP50Ms: z.number(),
  latencyP95Ms: z.number(),
  averageRequestsPerInvestigation: z.number(),
  averagePromptTokensPerInvestigation: z.number().optional(),
  averageCompletionTokensPerInvestigation: z.number().optional(),
  averageThinkingTokensPerInvestigation: z.number().optional(),
  averageTotalTokensPerInvestigation: z.number().optional(),
  estimatedCostPerInvestigationUsd: z.number().optional(),
  totalEstimatedCostUsd: z.number().optional(),
  failureRate: z.number(),
});

const confidenceIntervalSchema = z.object({
  mean: z.number(),
  lower: z.number(),
  upper: z.number(),
  halfWidth: z.number(),
  n: z.number(),
});

const multiSeedSummarySchema = z.object({
  seedCount: z.number(),
  seeds: z.array(z.union([z.number(), z.string()])),
  metrics: z.object({
    top1Accuracy: confidenceIntervalSchema,
    top3Accuracy: confidenceIntervalSchema,
    evidenceRecallAt5: confidenceIntervalSchema,
    citedEvidenceRecall: confidenceIntervalSchema,
  }),
  pooled: evaluationSummarySchema,
});

export const caseBenchmarkResultSchema = z.object({
  incidentId: z.string(),
  faultTruth: z.string(),
  predictedTop1: z.string().nullable(),
  predictedTop3: z.array(z.string()),
  top1Correct: z.boolean(),
  top3Correct: z.boolean(),
  latencyMs: z.number(),
  totalTokens: z.number(),
  estimatedCostUsd: z.number(),
  failed: z.boolean(),
});

export const benchmarkEntrySchema = z.object({
  id: z.string(),
  label: z.string(),
  kind: z.enum(["heuristic", "mock", "llm"]),
  model: z.string(),
  resolvedModelVersions: z.array(z.string()).optional(),
  embeddingModel: z.string().nullable(),
  summary: evaluationSummarySchema,
  rateLimitRetries: z.number().optional(),
  totalRetryWaitMs: z.number().optional(),
  pricingNote: z.string().optional(),
  multiSeed: multiSeedSummarySchema.optional(),
  caseResults: z.array(caseBenchmarkResultSchema).optional(),
});

const evaluationReportSchema = z.object({
  generatedAt: z.string(),
  model: z.string(),
  embeddingModel: z.string(),
  datasetSize: z.number(),
  splitCounts: z.object({ dev: z.number(), validation: z.number(), test: z.number() }),
  primary: evaluationSummarySchema,
  heuristicBaseline: evaluationSummarySchema.optional(),
  benchmarks: z.array(benchmarkEntrySchema).optional(),
  multiSeed: multiSeedSummarySchema.optional(),
  dataset: z.enum(["synthetic", "external"]).optional(),
  ablations: z.object({
    a_retrieval_vs_no_retrieval: z.object({
      withRetrieval: evaluationSummarySchema,
      withoutRetrieval: evaluationSummarySchema,
    }),
    b_history_vs_no_history: z.object({
      withHistory: evaluationSummarySchema,
      withoutHistory: evaluationSummarySchema,
    }),
    c_ranking_score_vs_model_score: z.object({
      rankingScoreTop1Accuracy: z.number(),
      modelScoreTop1Accuracy: z.number(),
    }),
    d_vector_only_vs_hybrid_retrieval: z.object({
      vectorOnlyTop1RunbookMatchRate: z.number(),
      hybridTop1RunbookMatchRate: z.number(),
    }),
    e_topology_ranking_on_vs_off: z
      .object({
        withTopology: evaluationSummarySchema,
        withoutTopology: evaluationSummarySchema,
      })
      .optional(),
  }),
  notes: z.array(z.string()),
});

export type EvaluationReport = z.infer<typeof evaluationReportSchema>;
export type EvaluationBenchmarkEntry = z.infer<typeof benchmarkEntrySchema>;

const DEFAULT_REPORT_PATH = path.resolve(process.cwd(), "data", "evaluation-report.json");

export function readEvaluationReport(reportPath: string = DEFAULT_REPORT_PATH): EvaluationReport | null {
  try {
    const raw = readFileSync(reportPath, "utf-8");
    return evaluationReportSchema.parse(JSON.parse(raw));
  } catch {
    return null;
  }
}
