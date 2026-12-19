import type { Repository } from "@/lib/db/repository";
import type { InvestigationResult } from "@/lib/investigation/pipeline";
import { estimateTokenCostUsd } from "@/lib/gemini/pricing";
import type { InvestigationMetric } from "@/lib/types";

export function buildSuccessMetric(params: {
  incidentId: string;
  modelName: string;
  result: InvestigationResult;
}): InvestigationMetric {
  const { incidentId, modelName, result } = params;
  const usage = result.tokenUsage;
  const model = result.analysisRun.model || modelName;
  return {
    id: globalThis.crypto.randomUUID(),
    incidentId,
    model,
    resolvedModelVersion: result.resolvedModelVersions[0] ?? null,
    latencyMs: result.analysisRun.latencyMs,
    promptTokens: usage.promptTokens,
    completionTokens: usage.completionTokens,
    thinkingTokens: usage.thinkingTokens,
    totalTokens: usage.totalTokens,
    estimatedCostUsd: estimateTokenCostUsd(model, usage),
    status: "succeeded",
    error: null,
    createdAt: new Date().toISOString(),
  };
}

export function buildFailureMetric(params: {
  incidentId: string;
  modelName: string;
  latencyMs: number;
  error: string;
}): InvestigationMetric {
  const { incidentId, modelName, latencyMs, error } = params;
  return {
    id: globalThis.crypto.randomUUID(),
    incidentId,
    model: modelName,
    resolvedModelVersion: null,
    latencyMs: Math.max(0, latencyMs),
    promptTokens: 0,
    completionTokens: 0,
    thinkingTokens: 0,
    totalTokens: 0,
    estimatedCostUsd: 0,
    status: "failed",
    error: error.slice(0, 500),
    createdAt: new Date().toISOString(),
  };
}

/** Persists a metric without ever failing the caller's investigation response. */
export async function saveInvestigationMetricSafely(
  repository: Repository,
  metric: InvestigationMetric,
): Promise<void> {
  try {
    await repository.saveInvestigationMetric(metric);
  } catch (error) {
    console.error("Failed to persist investigation metric:", error instanceof Error ? error.message : String(error));
  }
}
