import { describe, it, expect } from "vitest";
import { computeServiceSignalCounts, evaluateHeuristicCase, runHeuristicBaseline } from "@/lib/evaluation/heuristic-baseline";
import { loadIncidentManifests } from "@/lib/dataset/load-incident-manifests";
import type { Incident, LogEvent, MetricEvent } from "@/lib/types";

const baseIncident: Incident = {
  id: "INC-TEST",
  title: "Degraded response times observed",
  severity: "sev2",
  status: "open",
  startedAt: "2026-06-01T10:00:00.000Z",
  resolvedAt: null,
  rootCauseTruth: "cpu_spike",
  affectedServices: ["inventory-service", "checkout-service"],
  ownerId: null,
};

describe("computeServiceSignalCounts", () => {
  it("counts weighted error/warning logs and metric anomalies while ignoring steady baseline traffic", () => {
    const logs: LogEvent[] = [
      { id: "L1", incidentId: "INC-TEST", timestamp: "2026-06-01T10:00:00.000Z", service: "gateway", level: "info", template: "ok", count: 20 },
      { id: "L2", incidentId: "INC-TEST", timestamp: "2026-06-01T10:01:00.000Z", service: "inventory-service", level: "error", template: "cpu high", count: 5 },
      { id: "L3", incidentId: "INC-TEST", timestamp: "2026-06-01T10:02:00.000Z", service: "inventory-service", level: "warn", template: "lag", count: 3 },
    ];
    const metrics: MetricEvent[] = [
      // Steady gateway baseline
      { id: "M1", incidentId: "INC-TEST", timestamp: "2026-06-01T10:00:00.000Z", service: "gateway", metric: "latency_ms", value: 35 },
      { id: "M2", incidentId: "INC-TEST", timestamp: "2026-06-01T10:01:00.000Z", service: "gateway", metric: "latency_ms", value: 37 },
      { id: "M3", incidentId: "INC-TEST", timestamp: "2026-06-01T10:02:00.000Z", service: "gateway", metric: "latency_ms", value: 33 },
      { id: "M4", incidentId: "INC-TEST", timestamp: "2026-06-01T10:03:00.000Z", service: "gateway", metric: "latency_ms", value: 36 },
      // Ramping inventory-service cpu_percent
      { id: "M5", incidentId: "INC-TEST", timestamp: "2026-06-01T10:00:00.000Z", service: "inventory-service", metric: "cpu_percent", value: 20 },
      { id: "M6", incidentId: "INC-TEST", timestamp: "2026-06-01T10:01:00.000Z", service: "inventory-service", metric: "cpu_percent", value: 22 },
      { id: "M7", incidentId: "INC-TEST", timestamp: "2026-06-01T10:02:00.000Z", service: "inventory-service", metric: "cpu_percent", value: 78 },
      { id: "M8", incidentId: "INC-TEST", timestamp: "2026-06-01T10:03:00.000Z", service: "inventory-service", metric: "cpu_percent", value: 96 },
    ];

    const counts = computeServiceSignalCounts(logs, metrics);
    const inventory = counts.find((c) => c.service === "inventory-service");
    const gateway = counts.find((c) => c.service === "gateway");

    expect(inventory?.logErrorCount).toBe(5);
    expect(inventory?.logWarnCount).toBe(3);
    expect(inventory?.metricAnomalyCount).toBe(2);
    expect(inventory?.totalAnomalyScore).toBe(5 * 2 + 3 * 1 + 2);
    expect(gateway?.totalAnomalyScore).toBe(0);
  });
});

describe("runHeuristicBaseline", () => {
  it("ranks root causes deterministically by per-service error/anomaly counts without LLM calls", () => {
    const logs: LogEvent[] = [
      { id: "L1", incidentId: "INC-TEST", timestamp: "2026-06-01T10:01:00.000Z", service: "inventory-service", level: "error", template: "saturated", count: 12 },
    ];
    const metrics: MetricEvent[] = [
      { id: "M1", incidentId: "INC-TEST", timestamp: "2026-06-01T10:00:00.000Z", service: "inventory-service", metric: "cpu_percent", value: 18 },
      { id: "M2", incidentId: "INC-TEST", timestamp: "2026-06-01T10:01:00.000Z", service: "inventory-service", metric: "cpu_percent", value: 20 },
      { id: "M3", incidentId: "INC-TEST", timestamp: "2026-06-01T10:02:00.000Z", service: "inventory-service", metric: "cpu_percent", value: 85 },
      { id: "M4", incidentId: "INC-TEST", timestamp: "2026-06-01T10:03:00.000Z", service: "inventory-service", metric: "cpu_percent", value: 95 },
    ];

    const first = runHeuristicBaseline({ incident: baseIncident, logEvents: logs, metricEvents: metrics });
    const second = runHeuristicBaseline({ incident: baseIncident, logEvents: logs, metricEvents: metrics });

    expect(first.predictions[0]?.rootCause).toBe("cpu_spike");
    expect(second.predictions).toEqual(first.predictions);
    expect(first.citedEvidenceIds.length).toBeGreaterThan(0);
  });

  it("evaluates a real dataset manifest with zero requests, zero tokens, and zero unsupported citations", () => {
    const manifests = loadIncidentManifests();
    const cpuManifest = manifests.find((m) => m.incident.rootCauseTruth === "cpu_spike")!;
    const evalCase = evaluateHeuristicCase(cpuManifest);

    expect(evalCase.requestCount).toBe(0);
    expect(evalCase.totalTokens).toBe(0);
    expect(evalCase.estimatedCostUsd).toBe(0);
    expect(evalCase.unsupportedCitationCount).toBe(0);
    expect(evalCase.predictedRootCauses[0]).toBe("cpu_spike");
    expect(evalCase.evidenceCatalogSummaries.length).toBeGreaterThan(0);
  });
});
