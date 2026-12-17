import { describe, it, expect } from "vitest";
import { toIncidentTelemetry } from "@/lib/telemetry/to-incident";

const TRACE_ID = "4bf92f3577b34da6a3ce929d0e0e4736";
const GATEWAY_SPAN = "a1b2c3d4e5f60718";
const CHECKOUT_SPAN = "b2c3d4e5f6071829";
const PAYMENT_SPAN = "c3d4e5f60718293a";

function otelExport(): unknown {
  return {
    resourceSpans: [
      {
        resource: { attributes: [{ key: "service.name", value: { stringValue: "gateway" } }] },
        scopeSpans: [
          {
            spans: [
              {
                traceId: TRACE_ID,
                spanId: GATEWAY_SPAN,
                name: "POST /api/checkout",
                startTimeUnixNano: "1700000000000000000",
                endTimeUnixNano: "1700000000152000000",
                status: { code: 2, message: "upstream checkout failed" },
              },
            ],
          },
        ],
      },
      {
        resource: { attributes: [{ key: "service.name", value: { stringValue: "checkout-service" } }] },
        scopeSpans: [
          {
            spans: [
              {
                traceId: TRACE_ID,
                spanId: CHECKOUT_SPAN,
                parentSpanId: GATEWAY_SPAN,
                name: "POST /checkout",
                startTimeUnixNano: "1700000000002000000",
                endTimeUnixNano: "1700000002530000000",
                status: { code: 2, message: "upstream payment-service failed with status 500" },
              },
            ],
          },
        ],
      },
      {
        resource: { attributes: [{ key: "service.name", value: { stringValue: "payment-service" } }] },
        scopeSpans: [
          {
            spans: [
              {
                traceId: TRACE_ID,
                spanId: PAYMENT_SPAN,
                parentSpanId: CHECKOUT_SPAN,
                name: "POST /pay",
                startTimeUnixNano: "1700000000010000000",
                endTimeUnixNano: "1700000002510000000",
                status: { code: 2, message: "connection timeout waiting for pool" },
              },
            ],
          },
        ],
      },
    ],
  };
}

function prometheusExport(): unknown {
  return {
    status: "success",
    data: {
      resultType: "vector",
      result: [
        {
          metric: { __name__: "db_pool_active_connections", job: "payment-service" },
          value: [1700000002, "100"],
        },
      ],
    },
  };
}

function lokiExport(): unknown {
  return {
    status: "success",
    data: {
      resultType: "streams",
      result: [
        {
          stream: { service_name: "checkout-service", level: "error" },
          values: [
            [
              "1700000002500000000",
              JSON.stringify({ msg: "payment-service failed with status 500", level: "error", trace_id: TRACE_ID }),
            ],
          ],
        },
      ],
    },
  };
}

describe("toIncidentTelemetry", () => {
  it("converts raw OTel/Prometheus/Loki inputs and derives cross-service dependency edges", () => {
    const bundle = toIncidentTelemetry(
      { otel: otelExport(), prometheus: prometheusExport(), loki: lokiExport() },
      { incidentId: "INC-TEST-1", title: "Checkout failure" },
    );

    expect(bundle.incident).toMatchObject({
      id: "INC-TEST-1",
      title: "Checkout failure",
      rootCauseTruth: null,
      ownerId: null,
      startedAt: "2023-11-14T22:13:20.000Z",
      affectedServices: ["checkout-service", "gateway", "payment-service"],
    });

    // Error logs from both OTel error spans and the Loki stream are kept.
    expect(bundle.logEvents.length).toBe(4);
    expect(bundle.logEvents.every((event) => event.incidentId === "INC-TEST-1")).toBe(true);
    expect(bundle.logEvents.some((event) => event.template === "connection timeout waiting for pool")).toBe(true);
    expect(bundle.logEvents.some((event) => event.template === "payment-service failed with status 500")).toBe(true);

    expect(bundle.metricEvents).toEqual([
      {
        id: "INC-TEST-1-METRIC-1",
        incidentId: "INC-TEST-1",
        timestamp: "2023-11-14T22:13:22.000Z",
        service: "payment-service",
        metric: "db_pool_active_connections",
        value: 100,
      },
    ]);

    // Cross-service error propagation carries through: checkout -> payment and
    // gateway -> checkout, each with the failing callee counted as an error.
    expect(bundle.dependencies).toEqual([
      { sourceService: "checkout-service", targetService: "payment-service", callCount: 1, errorCount: 1 },
      { sourceService: "gateway", targetService: "checkout-service", callCount: 1, errorCount: 1 },
    ]);
  });

  it("converts a normalized fault-telemetry file and preserves its dependency edges", () => {
    const faultTelemetry = {
      incidentId: "INC-FAULT-001",
      fault: "db_connection_exhaustion",
      targetService: "payment-service",
      startedAt: "2026-03-01T10:00:00.000Z",
      completedAt: "2026-03-01T10:01:00.000Z",
      traces: [
        {
          traceId: TRACE_ID,
          spanId: PAYMENT_SPAN,
          parentSpanId: CHECKOUT_SPAN,
          service: "payment-service",
          name: "POST /pay",
          startTime: "2026-03-01T10:00:01.000Z",
          endTime: "2026-03-01T10:00:02.000Z",
          durationMs: 1000,
          status: "error",
          errorMessage: "connection timeout waiting for pool",
          attributes: {},
        },
      ],
      logs: [
        {
          id: "checkout-service:loki-0",
          timestamp: "2026-03-01T10:00:01.000Z",
          service: "checkout-service",
          level: "error",
          message: "connection timeout waiting for pool",
          traceId: TRACE_ID,
          spanId: PAYMENT_SPAN,
          attributes: {},
        },
      ],
      metrics: [
        {
          name: "db_pool_active_connections",
          service: "payment-service",
          labels: { job: "payment-service" },
          points: [{ timestamp: "2026-03-01T10:00:01.000Z", value: 100 }],
        },
      ],
      dependencies: [
        { sourceService: "gateway", targetService: "checkout-service", callCount: 3, errorCount: 3 },
        { sourceService: "checkout-service", targetService: "payment-service", callCount: 3, errorCount: 2 },
      ],
    };

    const bundle = toIncidentTelemetry(faultTelemetry);

    expect(bundle.incident.id).toBe("INC-FAULT-001");
    expect(bundle.incident.title).toBe("Fault telemetry: db_connection_exhaustion on payment-service");
    expect(bundle.incident.startedAt).toBe("2026-03-01T10:00:00.000Z");
    expect(bundle.logEvents).toHaveLength(1);
    expect(bundle.metricEvents).toHaveLength(1);
    // Provided edges are kept (not overwritten by the re-derived child edge).
    expect(bundle.dependencies).toEqual([
      { sourceService: "checkout-service", targetService: "payment-service", callCount: 3, errorCount: 2 },
      { sourceService: "gateway", targetService: "checkout-service", callCount: 3, errorCount: 3 },
    ]);
  });

  it("drops malformed edges and merges duplicates, then derives missing edges from spans", () => {
    const bundle = toIncidentTelemetry({
      incidentId: "INC-BAD-EDGES",
      dependencies: [
        null,
        { sourceService: "", targetService: "payment-service", callCount: 1, errorCount: 0 },
        { sourceService: "postgres", targetService: "postgres", callCount: 1, errorCount: 0 },
        { sourceService: "gateway", targetService: "checkout-service", callCount: -1, errorCount: 0 },
        { sourceService: "gateway", targetService: "checkout-service", callCount: "many", errorCount: 0 },
        { sourceService: "gateway", targetService: "payment-service", callCount: 2, errorCount: 1 },
        { sourceService: "gateway", targetService: "payment-service", callCount: 1, errorCount: 0 },
      ],
      otel: otelExport(),
    });

    expect(bundle.dependencies).toEqual([
      { sourceService: "checkout-service", targetService: "payment-service", callCount: 1, errorCount: 1 },
      { sourceService: "gateway", targetService: "checkout-service", callCount: 1, errorCount: 1 },
      { sourceService: "gateway", targetService: "payment-service", callCount: 3, errorCount: 1 },
    ]);
  });

  it("returns an empty bundle for empty or malformed input without throwing", () => {
    for (const input of [{}, null, "not json", { dependencies: "nope", traces: [null, 42] }, { otel: "bad", prometheus: {}, loki: [] }]) {
      const bundle = toIncidentTelemetry(input as unknown, { incidentId: "INC-EMPTY" });
      expect(bundle.incident.id).toBe("INC-EMPTY");
      expect(bundle.logEvents).toEqual([]);
      expect(bundle.metricEvents).toEqual([]);
      expect(bundle.dependencies).toEqual([]);
      expect(bundle.spans).toEqual([]);
    }
  });
});
