import { describe, it, expect } from "vitest";
import { parseOtelTraceExport } from "@/lib/telemetry/otel-parser";

const TRACE_ID = "4bf92f3577b34da6a3ce929d0e0e4736";
const GATEWAY_SPAN = "a1b2c3d4e5f60718";
const CHECKOUT_SPAN = "b2c3d4e5f6071829";
const PAYMENT_SPAN = "c3d4e5f60718293a";

/** A realistic OTLP/JSON export for one failing checkout request. */
function otelExport(): unknown {
  return {
    resourceSpans: [
      {
        resource: {
          attributes: [
            { key: "service.name", value: { stringValue: "gateway" } },
            { key: "service.version", value: { stringValue: "1.4.0" } },
          ],
        },
        scopeSpans: [
          {
            scope: { name: "opentelemetry.instrumentation.http" },
            spans: [
              {
                traceId: TRACE_ID,
                spanId: GATEWAY_SPAN,
                name: "POST /api/checkout",
                kind: 2,
                startTimeUnixNano: "1700000000000000000",
                endTimeUnixNano: "1700000000152000000",
                status: { code: 1 },
                attributes: [
                  { key: "http.method", value: { stringValue: "POST" } },
                  { key: "http.route", value: { stringValue: "/api/checkout" } },
                  { key: "http.status_code", value: { intValue: "200" } },
                ],
              },
            ],
          },
        ],
      },
      {
        resource: { attributes: [{ key: "service.name", value: { stringValue: "checkout-service" } }] },
        scopeSpans: [
          {
            scope: { name: "opentelemetry.instrumentation.http" },
            spans: [
              {
                traceId: TRACE_ID,
                spanId: CHECKOUT_SPAN,
                parentSpanId: GATEWAY_SPAN,
                name: "POST /checkout",
                kind: 2,
                startTimeUnixNano: "1700000000002000000",
                endTimeUnixNano: "1700000002530000000",
                status: { code: 2, message: "upstream payment-service failed with status 500" },
                attributes: [
                  { key: "http.method", value: { stringValue: "POST" } },
                  { key: "http.status_code", value: { intValue: "502" } },
                ],
              },
            ],
          },
        ],
      },
      {
        resource: { attributes: [{ key: "service.name", value: { stringValue: "payment-service" } }] },
        scopeSpans: [
          {
            scope: { name: "opentelemetry.instrumentation.http" },
            spans: [
              {
                traceId: TRACE_ID,
                spanId: PAYMENT_SPAN,
                parentSpanId: CHECKOUT_SPAN,
                name: "POST /pay",
                kind: 2,
                startTimeUnixNano: "1700000000010000000",
                endTimeUnixNano: "1700000002510000000",
                status: { code: 2, message: "connection timeout waiting for pool" },
                attributes: [
                  { key: "http.method", value: { stringValue: "POST" } },
                  { key: "http.status_code", value: { intValue: "500" } },
                  { key: "db.system", value: { stringValue: "postgres" } },
                ],
              },
            ],
          },
        ],
      },
    ],
  };
}

describe("parseOtelTraceExport", () => {
  it("normalizes spans from every resourceSpans entry with service, timestamps, duration and status", () => {
    const result = parseOtelTraceExport(otelExport());

    expect(result.skipped).toBe(0);
    expect(result.spans).toHaveLength(3);

    const [gateway, checkout, payment] = result.spans;
    expect(gateway).toMatchObject({
      traceId: TRACE_ID,
      spanId: GATEWAY_SPAN,
      parentSpanId: null,
      service: "gateway",
      name: "POST /api/checkout",
      startTime: "2023-11-14T22:13:20.000Z",
      endTime: "2023-11-14T22:13:20.152Z",
      durationMs: 152,
      status: "ok",
      errorMessage: null,
    });
    expect(gateway?.attributes["http.status_code"]).toBe(200);
    expect(gateway?.attributes["http.method"]).toBe("POST");

    expect(checkout).toMatchObject({
      parentSpanId: GATEWAY_SPAN,
      service: "checkout-service",
      durationMs: 2528,
      status: "error",
      errorMessage: "upstream payment-service failed with status 500",
    });

    expect(payment).toMatchObject({
      parentSpanId: CHECKOUT_SPAN,
      service: "payment-service",
      name: "POST /pay",
      durationMs: 2500,
      status: "error",
      errorMessage: "connection timeout waiting for pool",
    });
    expect(payment?.attributes["db.system"]).toBe("postgres");
  });

  it("emits one error log per failed span, with trace and span ids", () => {
    const { logs } = parseOtelTraceExport(otelExport());

    expect(logs.map((log) => log.service)).toEqual(["checkout-service", "payment-service"]);
    expect(logs.every((log) => log.level === "error")).toBe(true);
    expect(logs[1]).toMatchObject({
      traceId: TRACE_ID,
      spanId: PAYMENT_SPAN,
      message: "connection timeout waiting for pool",
      timestamp: "2023-11-14T22:13:20.010Z",
    });
    expect(logs[0]?.id).not.toBe(logs[1]?.id);
  });

  it("derives cross-service dependency edges from parent/child span pairs", () => {
    const { dependencies } = parseOtelTraceExport(otelExport());

    expect(dependencies).toEqual([
      { sourceService: "checkout-service", targetService: "payment-service", callCount: 1, errorCount: 1 },
      { sourceService: "gateway", targetService: "checkout-service", callCount: 1, errorCount: 1 },
    ]);
  });

  it("accepts raw JSON text and skips entries without usable ids or timestamps", () => {
    const result = parseOtelTraceExport(
      JSON.stringify({
        resourceSpans: [
          {
            resource: { attributes: [{ key: "service.name", value: { stringValue: "gateway" } }] },
            scopeSpans: [
              {
                spans: [
                  {
                    traceId: TRACE_ID,
                    spanId: GATEWAY_SPAN,
                    name: "GET /health",
                    startTimeUnixNano: "1700000000000000000",
                    endTimeUnixNano: "1700000000010000000",
                    status: { code: 0 },
                  },
                  { traceId: TRACE_ID, name: "missing span id" },
                  { traceId: TRACE_ID, spanId: "no-timestamps" },
                ],
              },
            ],
          },
        ],
      }),
    );

    expect(result.spans).toHaveLength(1);
    expect(result.spans[0]?.durationMs).toBe(10);
    expect(result.spans[0]?.status).toBe("unset");
    expect(result.skipped).toBe(2);
  });

  it("returns empty results for empty or malformed input", () => {
    for (const input of [{}, null, "not json", { resourceSpans: "nope" }]) {
      expect(parseOtelTraceExport(input)).toEqual({ spans: [], logs: [], dependencies: [], skipped: 0 });
    }
  });
});
