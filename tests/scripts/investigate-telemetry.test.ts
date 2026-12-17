import { describe, it, expect, afterEach } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  formatTelemetryInvestigationReport,
  investigateTelemetryFile,
  parseInvestigateTelemetryArgs,
} from "../../scripts/investigate-telemetry";

const tempDirs: string[] = [];

function writeTelemetryFixture(payload: unknown): string {
  const dir = mkdtempSync(path.join(tmpdir(), "investigate-telemetry-"));
  tempDirs.push(dir);
  const filePath = path.join(dir, "telemetry.json");
  writeFileSync(filePath, JSON.stringify(payload));
  return filePath;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function faultTelemetry(): unknown {
  const traceId = "4bf92f3577b34da6a3ce929d0e0e4736";
  const gatewaySpan = "a1b2c3d4e5f60718";
  const checkoutSpan = "b2c3d4e5f6071829";
  const paymentSpan = "c3d4e5f60718293a";
  return {
    incidentId: "INC-FAULT-TEST",
    fault: "db_connection_exhaustion",
    targetService: "payment-service",
    startedAt: "2026-03-01T10:00:00.000Z",
    traces: [
      {
        traceId,
        spanId: gatewaySpan,
        parentSpanId: null,
        service: "gateway",
        name: "POST /api/checkout",
        startTime: "2026-03-01T10:00:00.100Z",
        endTime: "2026-03-01T10:00:00.500Z",
        durationMs: 400,
        status: "error",
        errorMessage: "upstream checkout failed",
        attributes: {},
      },
      {
        traceId,
        spanId: checkoutSpan,
        parentSpanId: gatewaySpan,
        service: "checkout-service",
        name: "POST /checkout",
        startTime: "2026-03-01T10:00:00.150Z",
        endTime: "2026-03-01T10:00:00.450Z",
        durationMs: 300,
        status: "error",
        errorMessage: "upstream payment-service failed with status 500",
        attributes: {},
      },
      {
        traceId,
        spanId: paymentSpan,
        parentSpanId: checkoutSpan,
        service: "payment-service",
        name: "POST /pay",
        startTime: "2026-03-01T10:00:00.200Z",
        endTime: "2026-03-01T10:00:00.400Z",
        durationMs: 200,
        status: "error",
        errorMessage: "connection timeout waiting for pool",
        attributes: {},
      },
    ],
    logs: [
      {
        id: "payment-1",
        timestamp: "2026-03-01T10:00:00.200Z",
        service: "payment-service",
        level: "error",
        message: "connection timeout waiting for pool",
        traceId,
        spanId: paymentSpan,
        attributes: {},
      },
    ],
    metrics: [
      {
        name: "db_pool_active_connections",
        service: "payment-service",
        labels: {},
        points: [
          { timestamp: "2026-03-01T10:00:00.000Z", value: 10 },
          { timestamp: "2026-03-01T10:00:00.300Z", value: 100 },
        ],
      },
    ],
    dependencies: [
      { sourceService: "gateway", targetService: "checkout-service", callCount: 1, errorCount: 1 },
      { sourceService: "checkout-service", targetService: "payment-service", callCount: 1, errorCount: 1 },
    ],
  };
}

describe("parseInvestigateTelemetryArgs", () => {
  it("accepts the telemetry file as a positional argument or --file with overrides", () => {
    const positional = parseInvestigateTelemetryArgs(["data/fault-telemetry/INC-1.json"]);
    expect(positional.filePath).toBe(path.resolve("data/fault-telemetry/INC-1.json"));
    expect(positional.json).toBe(false);

    const flagged = parseInvestigateTelemetryArgs([
      "--file",
      "telemetry.json",
      "--incident",
      "INC-2",
      "--title",
      "Custom title",
      "--severity",
      "sev1",
      "--json",
    ]);
    expect(flagged).toMatchObject({
      incidentId: "INC-2",
      title: "Custom title",
      severity: "sev1",
      json: true,
    });
  });

  it("rejects a missing file path and an unknown severity", () => {
    expect(() => parseInvestigateTelemetryArgs([])).toThrow(/Missing telemetry file path/);
    expect(() => parseInvestigateTelemetryArgs(["telemetry.json", "--severity", "sev9"])).toThrow(
      /Unknown --severity/,
    );
  });
});

describe("investigateTelemetryFile (mock provider, no GEMINI_API_KEY)", () => {
  it("runs the investigation pipeline and reports ranked root causes, edges, and cited evidence", async () => {
    const originalKey = process.env.GEMINI_API_KEY;
    delete process.env.GEMINI_API_KEY;
    try {
      const filePath = writeTelemetryFixture(faultTelemetry());
      const { bundle, result } = await investigateTelemetryFile(filePath);

      expect(bundle.incident.id).toBe("INC-FAULT-TEST");
      expect(result.analysisRun.status).toBe("succeeded");
      expect(result.predictions.length).toBeGreaterThan(0);
      expect(result.predictions[0]?.rootCause).toBe("db_connection_pool_exhaustion");
      expect(result.evidence.length).toBeGreaterThan(0);

      const report = formatTelemetryInvestigationReport({ bundle, result });
      expect(report).toContain("Ranked root causes:");
      expect(report).toContain("1. db_connection_pool_exhaustion");
      expect(report).toContain("Dependency edges:");
      expect(report).toContain("checkout-service -> payment-service (calls=1, errors=1)");
      expect(report).toContain("gateway -> checkout-service (calls=1, errors=1)");
      expect(report).toContain("Cited evidence:");
      expect(report).toContain("[supporting]");
    } finally {
      if (originalKey !== undefined) process.env.GEMINI_API_KEY = originalKey;
    }
  });

  it("throws a friendly error for a missing or non-JSON file", async () => {
    await expect(investigateTelemetryFile("/nonexistent/telemetry.json")).rejects.toThrow(/Cannot read telemetry file/);

    const dir = mkdtempSync(path.join(tmpdir(), "investigate-telemetry-"));
    tempDirs.push(dir);
    const badPath = path.join(dir, "bad.json");
    writeFileSync(badPath, "not json");
    await expect(investigateTelemetryFile(badPath)).rejects.toThrow(/not valid JSON/);
  });
});
