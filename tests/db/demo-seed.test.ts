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

  it("seeds 5 varied incidents with telemetry, ranked root causes, evidence citations, and metrics", async () => {
    const repository = createMemoryRepository();
    const summary = await seedDemoDataset(repository);

    expect(summary.incidents).toBe(DEMO_INCIDENT_COUNT);
    expect(summary.incidents).toBe(5);
    expect(summary.logEvents).toBeGreaterThan(0);
    expect(summary.metricEvents).toBeGreaterThan(0);
    expect(summary.documents).toBeGreaterThan(0);
    expect(summary.analysisRuns).toBe(5);
    expect(summary.predictions).toBeGreaterThanOrEqual(5);
    expect(summary.evidence).toBeGreaterThan(0);
    expect(summary.recommendations).toBeGreaterThan(0);
    expect(summary.metrics).toBe(5);

    const incidents = await repository.listIncidents(null);
    expect(incidents).toHaveLength(5);

    // Demo variety: unique realistic titles, multiple fault types and services.
    expect(new Set(incidents.map((incident) => incident.title)).size).toBe(5);
    expect(new Set(incidents.map((incident) => incident.rootCauseTruth)).size).toBeGreaterThanOrEqual(4);
    const services = new Set(incidents.flatMap((incident) => incident.affectedServices));
    expect(services.size).toBeGreaterThanOrEqual(4);

    // Active incidents exist: 1-2 open/investigating, including a SEV1 or SEV2.
    const active = incidents.filter((incident) => incident.status !== "resolved");
    expect(active.length).toBeGreaterThanOrEqual(1);
    expect(active.length).toBeLessThanOrEqual(2);
    expect(active.some((incident) => incident.severity === "sev1" || incident.severity === "sev2")).toBe(true);
    expect(active.every((incident) => incident.resolvedAt === null)).toBe(true);
    for (const resolved of incidents.filter((incident) => incident.status === "resolved")) {
      expect(resolved.resolvedAt).not.toBeNull();
    }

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
      expect(predictions[0]?.rootCause).toBe(incident.rootCauseTruth);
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

  it("is idempotent when re-run and leaves no duplicate or stale demo rows", async () => {
    const repository = createMemoryRepository();
    // Simulate a legacy demo row from the older seed selection that should be pruned.
    await repository.upsertIncident({
      id: "INC-01-0002",
      title: "Customer reports of slow checkout",
      severity: "sev4",
      status: "resolved",
      startedAt: "2026-01-01T00:00:00.000Z",
      resolvedAt: "2026-01-01T00:30:00.000Z",
      rootCauseTruth: "db_connection_pool_exhaustion",
      affectedServices: ["payment-service", "checkout-service"],
      ownerId: null,
    });

    const first = await seedDemoDataset(repository);
    const firstIncidents = await repository.listIncidents(null);
    const firstLogCounts = new Map<string, number>();
    const firstMetricCounts = new Map<string, number>();
    for (const incident of firstIncidents) {
      firstLogCounts.set(incident.id, (await repository.listLogEvents(incident.id)).length);
      firstMetricCounts.set(incident.id, (await repository.listMetricEvents(incident.id)).length);
    }
    const firstInvestigationMetrics = await repository.listInvestigationMetrics();

    const second = await seedDemoDataset(repository);

    expect(second.incidents).toBe(first.incidents);
    expect(second.logEvents).toBe(first.logEvents);
    expect(second.metricEvents).toBe(first.metricEvents);
    expect(second.documents).toBe(first.documents);
    expect(second.metrics).toBe(first.metrics);

    const incidents = await repository.listIncidents(null);
    expect(incidents).toHaveLength(5);
    expect(incidents.some((incident) => incident.id === "INC-01-0002")).toBe(false);
    for (const incident of incidents) {
      expect((await repository.listLogEvents(incident.id)).length).toBe(firstLogCounts.get(incident.id));
      expect((await repository.listMetricEvents(incident.id)).length).toBe(firstMetricCounts.get(incident.id));
      const run = await repository.getLatestAnalysisRun(incident.id);
      expect(run?.status).toBe("succeeded");
    }
    const secondInvestigationMetrics = await repository.listInvestigationMetrics();
    expect(secondInvestigationMetrics).toHaveLength(5);
    expect(secondInvestigationMetrics.length).toBe(firstInvestigationMetrics.length);
  });

  it("fails loudly when an investigation_metrics insert fails instead of swallowing the error", async () => {
    const repository = createMemoryRepository();
    repository.saveInvestigationMetric = async () => {
      throw new Error("Supabase insert investigation metric failed [42P01]: missing table");
    };
    await expect(seedDemoDataset(repository)).rejects.toThrow(/insert investigation metric failed/);
  });
});
