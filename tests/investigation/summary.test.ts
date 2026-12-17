import { describe, it, expect } from "vitest";
import { buildIncidentSummary } from "@/lib/investigation/summary";
import type { Incident, LogEvent, MetricEvent } from "@/lib/types";

const incident: Incident = {
  id: "INC-0042",
  title: "Checkout errors spiking",
  severity: "sev1",
  status: "resolved",
  startedAt: "2026-01-01T10:00:00.000Z",
  resolvedAt: "2026-01-01T10:30:00.000Z",
  rootCauseTruth: "db_connection_pool_exhaustion",
  affectedServices: ["checkout-service", "payment-service"],
  ownerId: null,
};

describe("buildIncidentSummary", () => {
  it("includes core incident fields", () => {
    const summary = buildIncidentSummary(incident, [], []);
    expect(summary).toContain("INC-0042");
    expect(summary).toContain("Checkout errors spiking");
    expect(summary).toContain("sev1");
    expect(summary).toContain("checkout-service, payment-service");
  });

  it("aggregates repeated log templates by count and sorts most frequent first", () => {
    const logEvents: LogEvent[] = [
      { id: "L1", incidentId: "INC-0042", timestamp: "t1", service: "postgres", level: "error", template: "connection timeout", count: 3 },
      { id: "L2", incidentId: "INC-0042", timestamp: "t2", service: "postgres", level: "error", template: "connection timeout", count: 4 },
      { id: "L3", incidentId: "INC-0042", timestamp: "t3", service: "checkout-service", level: "warn", template: "retrying request", count: 1 },
    ];
    const summary = buildIncidentSummary(incident, logEvents, []);
    const lines = summary.split("\n");
    const connectionLine = lines.findIndex((l) => l.includes("connection timeout"));
    const retryLine = lines.findIndex((l) => l.includes("retrying request"));
    expect(connectionLine).toBeGreaterThan(-1);
    expect(connectionLine).toBeLessThan(retryLine);
    expect(summary).toContain("connection timeout (x7)");
  });

  it("shows metric peaks sorted by magnitude", () => {
    const metricEvents: MetricEvent[] = [
      { id: "M1", incidentId: "INC-0042", timestamp: "t1", service: "postgres", metric: "active_connections", value: 18 },
      { id: "M2", incidentId: "INC-0042", timestamp: "t2", service: "postgres", metric: "active_connections", value: 20 },
      { id: "M3", incidentId: "INC-0042", timestamp: "t3", service: "checkout-service", metric: "latency_ms", value: 150 },
    ];
    const summary = buildIncidentSummary(incident, [], metricEvents);
    expect(summary).toContain("postgres active_connections: peak 20 at t2");
    const lines = summary.split("\n");
    const latencyLine = lines.findIndex((l) => l.includes("latency_ms"));
    const connectionsLine = lines.findIndex((l) => l.includes("active_connections"));
    expect(latencyLine).toBeLessThan(connectionsLine);
  });

  it("omits the log/metric sections entirely when there are no events", () => {
    const summary = buildIncidentSummary(incident, [], []);
    expect(summary).not.toContain("Top log signals");
    expect(summary).not.toContain("Metric highlights");
  });

  it("prioritizes fatal/error/warn logs and anomalous metrics over noisy baseline info traffic", () => {
    const logEvents: LogEvent[] = [
      ...Array.from({ length: 6 }, (_, i) => ({
        id: `B${i}`,
        incidentId: "INC-0042",
        timestamp: `2026-01-01T10:0${i}:00.000Z`,
        service: "gateway",
        level: "info" as const,
        template: `baseline service ${i}`,
        count: 30,
      })),
      {
        id: "F1",
        incidentId: "INC-0042",
        timestamp: "2026-01-01T10:09:00.000Z",
        service: "payment-service",
        level: "fatal",
        template: "out of memory, process restarting",
        count: 1,
      },
    ];
    const metricEvents: MetricEvent[] = [
      // Flat steady memory_mb around 310
      ...[308, 311, 310, 315, 312, 309].map((value, i) => ({
        id: `BM${i}`,
        incidentId: "INC-0042",
        timestamp: `2026-01-01T10:0${i}:00.000Z`,
        service: "payment-service",
        metric: "memory_mb",
        value,
      })),
      // Anomalous step change in error_rate from 0.4 -> 42
      ...[0.4, 0.3, 0.5, 38, 41, 42].map((value, i) => ({
        id: `ER${i}`,
        incidentId: "INC-0042",
        timestamp: `2026-01-01T10:0${i}:00.000Z`,
        service: "checkout-service",
        metric: "error_rate",
        value,
      })),
    ];

    const summary = buildIncidentSummary(incident, logEvents, metricEvents);
    expect(summary).toContain("[fatal] payment-service: out of memory, process restarting (x1)");
    expect(summary).toContain("checkout-service error_rate: peak 42");
    expect(summary).toContain("normal points filtered");
    expect(summary).not.toContain("memory_mb");
  });
});
