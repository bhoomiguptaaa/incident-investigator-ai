import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createMemoryRepository } from "@/lib/db/memory-repository";
import { seedDemoDataset, DEMO_INCIDENT_COUNT } from "@/lib/db/demo-seed";
import { computeObservabilitySummary } from "@/lib/observability/metrics";

describe("seedDemoDataset", () => {
  const originalDemoMode = process.env.DEMO_MODE;

  beforeEach(() => {
    delete process.env.DEMO_MODE;
  });

  afterEach(() => {
    if (originalDemoMode !== undefined) process.env.DEMO_MODE = originalDemoMode;
    else delete process.env.DEMO_MODE;
  });

  it("seeds 5 incidents with telemetry, ranked root causes, evidence citations, and metrics", async () => {
    const repository = createMemoryRepository();
    const summary = await seedDemoDataset(repository);

    expect(summary.incidents).toBe(DEMO_INCIDENT_COUNT);
    expect(summary.incidents).toBe(5);
    expect(summary.logEvents).toBeGreaterThan(0);
    expect(summary.metricEvents).toBeGreaterThan(0);
    expect(summary.documents).toBeGreaterThan(0);
    expect(summary.metrics).toBe(5);

    const incidents = await repository.listIncidents(null);
    expect(incidents).toHaveLength(5);

    for (const incident of incidents) {
      const logs = await repository.listLogEvents(incident.id);
      const metrics = await repository.listMetricEvents(incident.id);
      expect(logs.length).toBeGreaterThan(0);
      expect(metrics.length).toBeGreaterThan(0);

      const run = await repository.getLatestAnalysisRun(incident.id);
      expect(run?.status).toBe("succeeded");
      const predictions = await repository.getPredictionsForRun(run!.id);
      expect(predictions.length).toBeGreaterThan(0);
      expect(predictions[0]?.confidence).toBeGreaterThan(0);
      const evidence = await repository.getEvidenceForPrediction(predictions[0]!.id);
      expect(evidence.length).toBeGreaterThan(0);
      const recommendations = await repository.getRecommendationsForRun(run!.id);
      expect(recommendations.length).toBeGreaterThan(0);
    }

    const docs = await repository.listDocuments();
    expect(docs.every((doc) => doc.embedding !== null)).toBe(true);

    const investigationMetrics = await repository.listInvestigationMetrics();
    expect(investigationMetrics).toHaveLength(5);
    // Seeded demo metric timestamps are staggered so rows do not look identical.
    expect(new Set(investigationMetrics.map((m) => m.createdAt)).size).toBe(5);
    const observability = computeObservabilitySummary(investigationMetrics);
    expect(observability.totalInvestigations).toBe(5);
    expect(observability.succeeded).toBe(5);
  });
});
