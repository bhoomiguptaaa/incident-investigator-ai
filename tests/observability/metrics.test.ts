import { describe, it, expect } from "vitest";
import { computeObservabilitySummary, hasMockModelRuns, recentInvestigationMetrics } from "@/lib/observability/metrics";
import type { InvestigationMetric } from "@/lib/types";

function metric(overrides: Partial<InvestigationMetric> = {}): InvestigationMetric {
  return {
    id: "M1",
    incidentId: "INC-1",
    model: "mock",
    resolvedModelVersion: null,
    latencyMs: 100,
    promptTokens: 1000,
    completionTokens: 100,
    thinkingTokens: 50,
    totalTokens: 1150,
    estimatedCostUsd: 0.001,
    status: "succeeded",
    error: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("computeObservabilitySummary", () => {
  it("returns zeroed metrics for no investigations", () => {
    const summary = computeObservabilitySummary([]);
    expect(summary.totalInvestigations).toBe(0);
    expect(summary.successRate).toBe(0);
    expect(summary.latencyP95Ms).toBe(0);
    expect(summary.totalEstimatedCostUsd).toBe(0);
  });

  it("aggregates success/failure rates, latency percentiles, tokens, and cost", () => {
    const summary = computeObservabilitySummary([
      metric({ id: "M1", latencyMs: 100, totalTokens: 1000, promptTokens: 800, completionTokens: 150, thinkingTokens: 50, estimatedCostUsd: 0.002 }),
      metric({ id: "M2", latencyMs: 200, totalTokens: 2000, promptTokens: 1600, completionTokens: 300, thinkingTokens: 100, estimatedCostUsd: 0.004 }),
      metric({ id: "M3", status: "failed", error: "boom", latencyMs: 300, totalTokens: 0, promptTokens: 0, completionTokens: 0, thinkingTokens: 0, estimatedCostUsd: 0 }),
      metric({ id: "M4", latencyMs: 400, totalTokens: 4000, promptTokens: 3000, completionTokens: 700, thinkingTokens: 300, estimatedCostUsd: 0.006 }),
    ]);

    expect(summary.totalInvestigations).toBe(4);
    expect(summary.succeeded).toBe(3);
    expect(summary.failed).toBe(1);
    expect(summary.successRate).toBeCloseTo(0.75, 10);
    expect(summary.failureRate).toBeCloseTo(0.25, 10);
    // sorted latencies [100, 200, 300, 400]: p50 index ceil(2)-1 = 1 -> 200; p95 -> 400
    expect(summary.latencyP50Ms).toBe(200);
    expect(summary.latencyP95Ms).toBe(400);
    expect(summary.averagePromptTokens).toBeCloseTo((800 + 1600 + 0 + 3000) / 4, 10);
    expect(summary.averageCompletionTokens).toBeCloseTo((150 + 300 + 0 + 700) / 4, 10);
    expect(summary.averageThinkingTokens).toBeCloseTo((50 + 100 + 0 + 300) / 4, 10);
    expect(summary.averageTotalTokens).toBeCloseTo((1000 + 2000 + 0 + 4000) / 4, 10);
    expect(summary.totalEstimatedCostUsd).toBeCloseTo(0.012, 10);
    expect(summary.averageEstimatedCostPerInvestigationUsd).toBeCloseTo(0.003, 10);
  });
});

describe("hasMockModelRuns", () => {
  it("is true when any row comes from the mock provider", () => {
    expect(hasMockModelRuns([metric({ model: "mock" }), metric({ model: "gemini-2.5-flash" })])).toBe(true);
  });

  it("is false when every row is a real model", () => {
    expect(hasMockModelRuns([metric({ model: "gemini-2.5-flash" })])).toBe(false);
    expect(hasMockModelRuns([])).toBe(false);
  });
});

describe("recentInvestigationMetrics", () => {
  it("sorts newest first and caps the list", () => {
    const metrics = [
      metric({ id: "old", createdAt: "2026-01-01T00:00:00.000Z" }),
      metric({ id: "new", createdAt: "2026-01-03T00:00:00.000Z" }),
      metric({ id: "mid", createdAt: "2026-01-02T00:00:00.000Z" }),
    ];
    expect(recentInvestigationMetrics(metrics, 2).map((m) => m.id)).toEqual(["new", "mid"]);
  });
});
