import { describe, it, expect } from "vitest";
import { parseLokiQueryRangeResponse } from "@/lib/telemetry/loki-parser";

const TRACE_ID = "4bf92f3577b34da6a3ce929d0e0e4736";
const CHECKOUT_SPAN = "b2c3d4e5f6071829";

function lokiExport(): unknown {
  return {
    status: "success",
    data: {
      resultType: "streams",
      result: [
        {
          stream: { service_name: "checkout-service", level: "error", job: "checkout" },
          values: [
            [
              "1700000001500000000",
              "payment-service timeout while waiting for a database connection",
            ],
            [
              "1700000000000000000",
              JSON.stringify({
                msg: "upstream payment-service failed with status 500",
                level: "error",
                trace_id: TRACE_ID,
                span_id: CHECKOUT_SPAN,
                status: 502,
                route: "/checkout",
              }),
            ],
          ],
        },
        {
          stream: { service_name: "inventory-service", level: "info" },
          values: [["1700000002000000000", JSON.stringify({ message: "cache hit", level: "info", cache: "redis" })]],
        },
      ],
    },
  };
}

describe("parseLokiQueryRangeResponse", () => {
  it("normalizes streams into time-ordered structured log records", () => {
    const logs = parseLokiQueryRangeResponse(lokiExport());

    expect(logs).toHaveLength(3);
    expect(logs.map((log) => log.timestamp)).toEqual([
      "2023-11-14T22:13:20.000Z",
      "2023-11-14T22:13:21.500Z",
      "2023-11-14T22:13:22.000Z",
    ]);
    expect(new Set(logs.map((log) => log.id)).size).toBe(3);
  });

  it("parses JSON log lines and keeps structured fields as attributes", () => {
    const logs = parseLokiQueryRangeResponse(lokiExport());
    const [structured, plainText, inventory] = logs;

    expect(structured).toMatchObject({
      service: "checkout-service",
      level: "error",
      message: "upstream payment-service failed with status 500",
      traceId: TRACE_ID,
      spanId: CHECKOUT_SPAN,
    });
    expect(structured?.attributes).toMatchObject({ status: 502, route: "/checkout", job: "checkout" });

    expect(plainText).toMatchObject({
      service: "checkout-service",
      level: "error",
      message: "payment-service timeout while waiting for a database connection",
      traceId: null,
    });

    expect(inventory).toMatchObject({ service: "inventory-service", level: "info", message: "cache hit" });
    expect(inventory?.attributes["cache"]).toBe("redis");
  });

  it("accepts raw JSON text and infers levels for unstructured lines", () => {
    const logs = parseLokiQueryRangeResponse(
      JSON.stringify({
        status: "success",
        data: {
          resultType: "streams",
          result: [
            {
              stream: { service_name: "payment-service" },
              values: [
                ["1700000000000000000", "WARN retrying request after connection reset"],
                ["1700000001000000000", "started payment worker"],
                ["1700000002000000000", "FATAL worker crashed"],
              ],
            },
          ],
        },
      }),
    );

    expect(logs.map((log) => log.level)).toEqual(["warn", "info", "fatal"]);
  });

  it("returns an empty list for malformed or empty payloads", () => {
    for (const input of [{}, null, "not json", { data: { result: "nope" } }]) {
      expect(parseLokiQueryRangeResponse(input)).toEqual([]);
    }
  });
});
