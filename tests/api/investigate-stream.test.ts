import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { resetRepositoryForTests, getRepository } from "@/lib/db/index";
import { resetProvidersForTests } from "@/lib/gemini/index";
import { resetRateLimiterForTests } from "@/lib/security/rate-limit";
import { POST as investigateStream } from "@/app/api/incidents/[id]/investigate/stream/route";
import type { InvestigationStreamEvent } from "@/lib/investigation/stream-events";

const incident = {
  id: "INC-0042",
  title: "Checkout errors spiking",
  severity: "sev1" as const,
  status: "resolved" as const,
  startedAt: "2026-01-01T10:00:00.000Z",
  resolvedAt: "2026-01-01T10:30:00.000Z",
  rootCauseTruth: "db_connection_pool_exhaustion",
  affectedServices: ["checkout-service", "payment-service"],
  ownerId: null,
};

async function seed() {
  const repo = getRepository();
  await repo.upsertIncident(incident);
  await repo.insertLogEvents([
    {
      id: "L1",
      incidentId: incident.id,
      timestamp: "2026-01-01T10:05:00.000Z",
      service: "postgres",
      level: "error",
      template: "connection pool limit reached, connection timeout",
      count: 5,
    },
  ]);
  await repo.insertMetricEvents([
    { id: "M1", incidentId: incident.id, timestamp: "2026-01-01T10:05:30.000Z", service: "postgres", metric: "active_connections", value: 20 },
  ]);
  await repo.upsertDocument({
    id: "DOC-1",
    title: "Connection pool runbook",
    body: "diagnose postgres connection pool exhaustion and connection timeout issues",
    docType: "runbook",
    embedding: null,
  });
}

function postRequest(): Request {
  return new Request("http://localhost/api/incidents/INC-0042/investigate/stream", {
    method: "POST",
    headers: { "x-forwarded-for": "203.0.113.20" },
  });
}

function parseEvents(text: string): InvestigationStreamEvent[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as InvestigationStreamEvent);
}

describe("POST /api/incidents/:id/investigate/stream", () => {
  beforeEach(async () => {
    resetRepositoryForTests();
    resetProvidersForTests();
    resetRateLimiterForTests();
    await seed();
  });

  it("streams telemetry -> context -> hypotheses -> final in order and persists the report", async () => {
    const response = await investigateStream(postRequest(), { params: Promise.resolve({ id: incident.id }) });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/x-ndjson");

    const events = parseEvents(await response.text());
    expect(events.map((event) => event.type)).toEqual(["telemetry", "context", "hypotheses", "final"]);

    const telemetry = events[0]!;
    expect(telemetry.type).toBe("telemetry");
    if (telemetry.type === "telemetry") {
      expect(telemetry.logEventCount).toBe(1);
      expect(telemetry.metricEventCount).toBe(1);
      expect(telemetry.summary).toContain(incident.title);
    }

    const context = events[1]!;
    if (context.type === "context") {
      expect(context.retrievedDocuments).toBeGreaterThanOrEqual(0);
      expect(context.similarIncidents).toBeGreaterThanOrEqual(0);
      expect(context.evidenceCatalogSize).toBeGreaterThan(0);
    }

    const hypotheses = events[2]!;
    if (hypotheses.type === "hypotheses") {
      expect(hypotheses.hypotheses.length).toBeGreaterThan(0);
      expect(hypotheses.hypotheses[0]?.rootCause).toBe("db_connection_pool_exhaustion");
      expect(hypotheses.citations.length).toBeGreaterThan(0);
      expect(hypotheses.citations[0]?.summary.length).toBeGreaterThan(0);
    }

    const finalEvent = events[3]!;
    expect(finalEvent.type).toBe("final");
    if (finalEvent.type === "final") {
      expect(finalEvent.report.finalRootCause).toBe("db_connection_pool_exhaustion");
      expect(finalEvent.report.predictions.length).toBeGreaterThan(0);
    }

    const repo = getRepository();
    const savedRun = await repo.getLatestAnalysisRun(incident.id);
    expect(savedRun?.status).toBe("succeeded");
    const metrics = await repo.listInvestigationMetrics();
    expect(metrics).toHaveLength(1);
    expect(metrics[0]?.status).toBe("succeeded");
    expect(metrics[0]?.incidentId).toBe(incident.id);
  });

  it("emits a sanitized storage error event when persistence throws", async () => {
    const repo = getRepository();
    const spy = vi
      .spyOn(repo, "saveEvidence")
      .mockRejectedValueOnce(new Error("Supabase insert evidence failed: secret-db-host"));

    const response = await investigateStream(postRequest(), { params: Promise.resolve({ id: incident.id }) });
    expect(response.status).toBe(200);
    const events = parseEvents(await response.text());
    const last = events[events.length - 1]!;
    expect(last.type).toBe("error");
    if (last.type === "error") {
      expect(last.code).toBe("storage");
      expect(last.error).toMatch(/could not be saved/i);
      expect(last.error).not.toContain("secret-db-host");
    }
    const metrics = await repo.listInvestigationMetrics();
    expect(metrics.some((metric) => metric.status === "failed")).toBe(true);
    spy.mockRestore();
  });

  it("returns 429 with Retry-After once the rate limit is exceeded", async () => {
    let lastResponse: Response | undefined;
    for (let i = 0; i < 25; i += 1) {
      lastResponse = await investigateStream(postRequest(), { params: Promise.resolve({ id: incident.id }) });
      await lastResponse.arrayBuffer();
    }
    expect(lastResponse?.status).toBe(429);
    expect(Number(lastResponse?.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);
  });

  it("returns 400 for an invalid incident id and 404 for a missing one before streaming", async () => {
    const bad = await investigateStream(postRequest(), { params: Promise.resolve({ id: "" }) });
    expect(bad.status).toBe(400);
    const missing = await investigateStream(postRequest(), { params: Promise.resolve({ id: "missing" }) });
    expect(missing.status).toBe(404);
  });

  describe("stream error handling", () => {
    const originalFetch = globalThis.fetch;
    const originalKey = process.env.GEMINI_API_KEY;

    beforeEach(() => {
      process.env.GEMINI_API_KEY = "test-key";
      resetProvidersForTests();
      resetRateLimiterForTests();
      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: false,
        status: 500,
        text: async () => "provider exploded",
      }) as unknown as typeof fetch;
    });

    afterEach(() => {
      globalThis.fetch = originalFetch;
      if (originalKey) process.env.GEMINI_API_KEY = originalKey;
      else delete process.env.GEMINI_API_KEY;
      resetProvidersForTests();
    });

    it("emits an error event after upstream failure and records a failed metric", async () => {
      const response = await investigateStream(postRequest(), { params: Promise.resolve({ id: incident.id }) });
      expect(response.status).toBe(200);
      const events = parseEvents(await response.text());
      // The failure happens during candidate generation, after telemetry and context.
      expect(events.map((event) => event.type)).toEqual(["telemetry", "context", "error"]);
      const errorEvent = events[2]!;
      if (errorEvent.type === "error") {
        expect(errorEvent.code).toBe("upstream");
        expect(errorEvent.error).toMatch(/upstream provider error/i);
      }

      const repo = getRepository();
      const metrics = await repo.listInvestigationMetrics();
      expect(metrics).toHaveLength(1);
      expect(metrics[0]?.status).toBe("failed");
      expect(metrics[0]?.error).toBeTruthy();
    });

    it("emits periodic keepalive events while awaiting a slow LLM call and closes cleanly on demo fallback", async () => {
      vi.useFakeTimers();
      process.env.DEMO_MODE = "true";
      resetProvidersForTests();
      resetRateLimiterForTests();

      const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

      // Mock fetch: embeddings succeed fast, generateContent stalls past the 10s DEMO_MODE timeout.
      globalThis.fetch = vi.fn((url: string | URL, init?: RequestInit) => {
        const target = String(url);
        if (target.includes("batchEmbedContents")) {
          return Promise.resolve({
            ok: true,
            status: 200,
            json: async () => ({ embeddings: [{ values: new Array(768).fill(0.1) }] }),
            text: async () => "",
          } as Response);
        }
        return new Promise<Response>((_, reject) => {
          const signal = init?.signal;
          const onAbort = () =>
            reject(signal?.reason ?? new DOMException("The operation was aborted due to timeout", "TimeoutError"));
          if (signal?.aborted) {
            onAbort();
            return;
          }
          signal?.addEventListener("abort", onAbort, { once: true });
        });
      }) as unknown as typeof fetch;

      try {
        const response = await investigateStream(postRequest(), { params: Promise.resolve({ id: incident.id }) });
        expect(response.status).toBe(200);
        const textPromise = response.text();

        // Advance past two 5s keepalive ticks and the 10s demo timeout so fallback completes.
        await vi.advanceTimersByTimeAsync(11_000);
        const events = parseEvents(await textPromise);

        const types = events.map((event) => event.type);
        expect(types).toContain("telemetry");
        expect(types).toContain("context");
        expect(types).toContain("keepalive");
        expect(types[types.length - 1]).toBe("final");

        const finalEvent = events[events.length - 1]!;
        if (finalEvent.type === "final") {
          expect(finalEvent.report.analysisRun.model).toBe("mock");
          expect(finalEvent.report.fallbackReason).toBe("Gemini timeout — fell back to mock");
        }
      } finally {
        delete process.env.DEMO_MODE;
        vi.useRealTimers();
        errSpy.mockRestore();
        warnSpy.mockRestore();
      }
    });
  });
});
