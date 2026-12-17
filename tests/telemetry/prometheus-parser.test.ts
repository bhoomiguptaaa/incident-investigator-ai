import { describe, it, expect } from "vitest";
import { parsePrometheusQueryResponse } from "@/lib/telemetry/prometheus-parser";

describe("parsePrometheusQueryResponse", () => {
  it("normalizes an instant vector into metric series with labels and an ISO timestamp", () => {
    const series = parsePrometheusQueryResponse({
      status: "success",
      data: {
        resultType: "vector",
        result: [
          {
            metric: {
              __name__: "http_requests_total",
              job: "payment-service",
              instance: "payment-service:8080",
              route: "/pay",
              code: "500",
            },
            value: [1700000000.5, "42"],
          },
          {
            metric: { __name__: "http_requests_total", job: "payment-service", route: "/pay", code: "200" },
            value: [1700000000.5, "128"],
          },
        ],
      },
    });

    expect(series).toHaveLength(2);
    expect(series[0]).toEqual({
      name: "http_requests_total",
      service: "payment-service",
      labels: { job: "payment-service", instance: "payment-service:8080", route: "/pay", code: "500" },
      points: [{ timestamp: "2023-11-14T22:13:20.500Z", value: 42 }],
    });
    // The metric name is promoted to `name` and not duplicated in labels.
    expect(series[0]?.labels).not.toHaveProperty("__name__");
  });

  it("normalizes a range matrix into time-ordered points", () => {
    const series = parsePrometheusQueryResponse(
      JSON.stringify({
        status: "success",
        data: {
          resultType: "matrix",
          result: [
            {
              metric: { __name__: "db_pool_active_connections", service: "postgres", state: "active" },
              values: [
                [1700000060, "100"],
                [1700000000, "18"],
                [1700000030, "64"],
              ],
            },
          ],
        },
      }),
    );

    expect(series).toHaveLength(1);
    expect(series[0]?.service).toBe("postgres");
    expect(series[0]?.labels).toEqual({ service: "postgres", state: "active" });
    expect(series[0]?.points).toEqual([
      { timestamp: "2023-11-14T22:13:20.000Z", value: 18 },
      { timestamp: "2023-11-14T22:13:50.000Z", value: 64 },
      { timestamp: "2023-11-14T22:14:20.000Z", value: 100 },
    ]);
  });

  it("falls back to the instance label for service and skips NaN/Inf samples", () => {
    const series = parsePrometheusQueryResponse({
      status: "success",
      data: {
        resultType: "vector",
        result: [
          {
            metric: { __name__: "http_request_duration_seconds", instance: "checkout-service:8080" },
            value: [1700000000, "NaN"],
          },
          {
            metric: { __name__: "http_request_duration_seconds", instance: "checkout-service:8080" },
            value: [1700000001, "1.25"],
          },
          { metric: { __name__: "up" }, value: [1700000000, "+Inf"] },
        ],
      },
    });

    expect(series).toHaveLength(1);
    expect(series[0]?.service).toBe("checkout-service");
    expect(series[0]?.points).toEqual([{ timestamp: "2023-11-14T22:13:21.000Z", value: 1.25 }]);
  });

  it("returns an empty list for malformed or empty payloads", () => {
    for (const input of [{}, null, "not json", { data: { result: "nope" } }]) {
      expect(parsePrometheusQueryResponse(input)).toEqual([]);
    }
  });
});
