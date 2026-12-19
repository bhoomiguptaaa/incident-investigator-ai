import type { InvestigationMetric } from "@/lib/types";

export interface ObservabilitySummary {
  totalInvestigations: number;
  succeeded: number;
  failed: number;
  successRate: number;
  failureRate: number;
  latencyP50Ms: number;
  latencyP95Ms: number;
  averagePromptTokens: number;
  averageCompletionTokens: number;
  averageThinkingTokens: number;
  averageTotalTokens: number;
  totalEstimatedCostUsd: number;
  averageEstimatedCostPerInvestigationUsd: number;
}

function percentile(sortedValues: number[], p: number): number {
  if (sortedValues.length === 0) return 0;
  const index = Math.min(sortedValues.length - 1, Math.ceil(p * sortedValues.length) - 1);
  return sortedValues[Math.max(0, index)] ?? 0;
}

function average(values: number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

export function computeObservabilitySummary(metrics: InvestigationMetric[]): ObservabilitySummary {
  const totalInvestigations = metrics.length;
  if (totalInvestigations === 0) {
    return {
      totalInvestigations: 0,
      succeeded: 0,
      failed: 0,
      successRate: 0,
      failureRate: 0,
      latencyP50Ms: 0,
      latencyP95Ms: 0,
      averagePromptTokens: 0,
      averageCompletionTokens: 0,
      averageThinkingTokens: 0,
      averageTotalTokens: 0,
      totalEstimatedCostUsd: 0,
      averageEstimatedCostPerInvestigationUsd: 0,
    };
  }

  const succeeded = metrics.filter((m) => m.status === "succeeded").length;
  const failed = totalInvestigations - succeeded;
  const sortedLatencies = metrics.map((m) => m.latencyMs).sort((a, b) => a - b);
  const totalEstimatedCostUsd = metrics.reduce((sum, m) => sum + (m.estimatedCostUsd ?? 0), 0);

  return {
    totalInvestigations,
    succeeded,
    failed,
    successRate: succeeded / totalInvestigations,
    failureRate: failed / totalInvestigations,
    latencyP50Ms: percentile(sortedLatencies, 0.5),
    latencyP95Ms: percentile(sortedLatencies, 0.95),
    averagePromptTokens: average(metrics.map((m) => m.promptTokens ?? 0)),
    averageCompletionTokens: average(metrics.map((m) => m.completionTokens ?? 0)),
    averageThinkingTokens: average(metrics.map((m) => m.thinkingTokens ?? 0)),
    averageTotalTokens: average(metrics.map((m) => m.totalTokens ?? 0)),
    totalEstimatedCostUsd,
    averageEstimatedCostPerInvestigationUsd: totalEstimatedCostUsd / totalInvestigations,
  };
}

/** True when any row came from the deterministic mock provider (not live Gemini). */
export function hasMockModelRuns(metrics: InvestigationMetric[]): boolean {
  return metrics.some((metric) => metric.model.toLowerCase().includes("mock"));
}

/** Most recent metrics first, capped to `limit`. */
export function recentInvestigationMetrics(metrics: InvestigationMetric[], limit = 25): InvestigationMetric[] {
  return [...metrics]
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, limit);
}
