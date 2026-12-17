import { describe, it, expect } from "vitest";
import { runInvestigation } from "@/lib/investigation/pipeline";
import { createMockEmbeddingProvider, createMockLLMProvider } from "@/lib/gemini/mock-provider";
import { createHallucinatingLLMProvider } from "./fixtures/hallucinating-llm-provider";
import type { DocumentRecord, Incident, LogEvent, MetricEvent } from "@/lib/types";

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

const logEvents: LogEvent[] = [
  { id: "L1", incidentId: incident.id, timestamp: "2026-01-01T10:05:00.000Z", service: "postgres", level: "error", template: "connection pool limit reached, connection timeout", count: 5 },
  { id: "L2", incidentId: incident.id, timestamp: "2026-01-01T10:06:00.000Z", service: "payment-service", level: "warn", template: "retrying after db error", count: 3 },
];

const metricEvents: MetricEvent[] = [
  { id: "M1", incidentId: incident.id, timestamp: "2026-01-01T10:05:30.000Z", service: "postgres", metric: "active_connections", value: 20 },
];

async function embeddedDocs(): Promise<DocumentRecord[]> {
  const provider = createMockEmbeddingProvider();
  const raw = [
    { id: "DOC-1", title: "Connection pool runbook", body: "diagnose postgres connection pool exhaustion and connection timeout issues", docType: "runbook" as const },
  ];
  const vectors = await provider.embed(raw.map((d) => `${d.title} ${d.body}`));
  return raw.map((d, i) => ({ ...d, embedding: vectors[i] ?? null }));
}

describe("runInvestigation", () => {
  it("produces a final root cause matching the injected fault, with only catalog-backed evidence", async () => {
    const documents = await embeddedDocs();
    const result = await runInvestigation({
      incident,
      logEvents,
      metricEvents,
      documents,
      historicalIncidents: [],
      llmProvider: createMockLLMProvider(),
      embeddingProvider: createMockEmbeddingProvider(),
    });

    expect(result.predictions[0]?.rootCause).toBe("db_connection_pool_exhaustion");
    expect(result.predictions[0]?.rank).toBe(1);

    // Cross-reference by (sourceType, sourceId) -- the catalog's own "id"
    // field (LOG-1, DOC-1, ...) is a different id space from sourceId (the
    // underlying log/metric/doc/incident's real id), so comparing sets of
    // just one or the other wouldn't actually verify every piece of
    // persisted evidence traces back to a real catalog entry.
    const catalogSourceKeys = new Set(result.evidenceCatalog.map((c) => `${c.sourceType}:${c.sourceId}`));
    expect(catalogSourceKeys.size).toBeGreaterThan(0);
    for (const item of result.evidence) {
      expect(catalogSourceKeys.has(`${item.sourceType}:${item.sourceId}`)).toBe(true);
    }
    expect(result.candidateDiagnostics.every((d) => d.unsupportedCitationCount === 0)).toBe(true);
  });

  it("predictions are sorted by descending ranking score (confidence field)", async () => {
    const documents = await embeddedDocs();
    const result = await runInvestigation({
      incident,
      logEvents,
      metricEvents,
      documents,
      historicalIncidents: [],
      llmProvider: createMockLLMProvider(),
      embeddingProvider: createMockEmbeddingProvider(),
    });

    for (let i = 1; i < result.predictions.length; i += 1) {
      const prev = result.predictions[i - 1];
      const curr = result.predictions[i];
      if (prev && curr) expect(prev.confidence).toBeGreaterThanOrEqual(curr.confidence);
    }
  });

  it("generates recommendations tied to the analysis run", async () => {
    const documents = await embeddedDocs();
    const result = await runInvestigation({
      incident,
      logEvents,
      metricEvents,
      documents,
      historicalIncidents: [],
      llmProvider: createMockLLMProvider(),
      embeddingProvider: createMockEmbeddingProvider(),
    });

    expect(result.recommendations.length).toBeGreaterThan(0);
    for (const rec of result.recommendations) {
      expect(rec.analysisRunId).toBe(result.analysisRun.id);
    }
  });

  it("counts at least 4 provider requests (2 embeddings, generate candidates, generate actions) plus one verify per candidate", async () => {
    const documents = await embeddedDocs();
    const result = await runInvestigation({
      incident,
      logEvents,
      metricEvents,
      documents,
      historicalIncidents: [],
      llmProvider: createMockLLMProvider(),
      embeddingProvider: createMockEmbeddingProvider(),
    });

    expect(result.requestCount).toBe(4 + result.candidateDiagnostics.length);
  });

  it("records a succeeded analysis run with a non-negative latency", async () => {
    const documents = await embeddedDocs();
    const result = await runInvestigation({
      incident,
      logEvents,
      metricEvents,
      documents,
      historicalIncidents: [],
      llmProvider: createMockLLMProvider(),
      embeddingProvider: createMockEmbeddingProvider(),
    });

    expect(result.analysisRun.status).toBe("succeeded");
    expect(result.analysisRun.latencyMs).toBeGreaterThanOrEqual(0);
    expect(result.analysisRun.model).toBe("mock");
  });

  it("does not crash for a freshly opened incident with no logs, metrics, docs, or history yet", async () => {
    const emptyIncident = { ...incident, status: "open" as const, resolvedAt: null };
    const result = await runInvestigation({
      incident: emptyIncident,
      logEvents: [],
      metricEvents: [],
      documents: [],
      historicalIncidents: [],
      llmProvider: createMockLLMProvider(),
      embeddingProvider: createMockEmbeddingProvider(),
    });

    expect(result.analysisRun.status).toBe("succeeded");
    expect(result.predictions[0]?.rootCause).toBe("unknown");
    expect(result.evidence).toEqual([]);
    expect(result.recommendations.length).toBeGreaterThan(0);
  });

  it("does not let citing an unlabeled historical symptom title outweigh hard telemetry and matching runbooks", async () => {
    const documents = await embeddedDocs();
    const customProvider = {
      name: "custom-test",
      async generateCandidates() {
        return {
          candidates: [
            {
              rootCause: "db_connection_pool_exhaustion",
              score: 0.95,
              supportingEvidenceIds: ["LOG-1", "METRIC-1", "DOC-1"],
              contradictingEvidenceIds: [],
            },
            {
              rootCause: "dependency_timeout",
              score: 0.25,
              supportingEvidenceIds: ["LOG-2", "INC-1"],
              contradictingEvidenceIds: [],
            },
          ],
        };
      },
      async verifyCandidate({ candidate }: { candidate: { supportingEvidenceIds: string[] } }) {
        return { confirmedEvidenceIds: candidate.supportingEvidenceIds };
      },
      async generateActions() {
        return { actions: ["inspect connections"] };
      },
    };

    const result = await runInvestigation({
      incident,
      logEvents,
      metricEvents,
      documents,
      historicalIncidents: [{ incident: { ...incident, id: "INC-0099" }, summary: "Checkout errors spiking" }],
      llmProvider: customProvider,
      embeddingProvider: createMockEmbeddingProvider(),
    });

    expect(result.predictions[0]?.rootCause).toBe("db_connection_pool_exhaustion");
  });

  it("ranks an upstream faulting service ahead of a downstream cascade candidate", async () => {
    const documents = await embeddedDocs();
    const cascadeLogs: LogEvent[] = [
      {
        id: "LOG-PAYMENT",
        incidentId: incident.id,
        timestamp: "2026-01-01T10:01:00.000Z",
        service: "payment-service",
        level: "fatal",
        template: "payment-service out of memory, process restarting",
        count: 1,
      },
      {
        id: "LOG-CHECKOUT",
        incidentId: incident.id,
        timestamp: "2026-01-01T10:02:00.000Z",
        service: "checkout-service",
        level: "error",
        template: "upstream payment-service timeout",
        count: 1,
      },
    ];
    const customProvider = {
      name: "custom-topology-test",
      async generateCandidates() {
        return {
          candidates: [
            {
              rootCause: "dependency_timeout",
              score: 0.95,
              supportingEvidenceIds: ["LOG-2"],
              contradictingEvidenceIds: [],
            },
            {
              rootCause: "memory_leak",
              score: 0.5,
              supportingEvidenceIds: ["LOG-1"],
              contradictingEvidenceIds: [],
            },
          ],
        };
      },
      async verifyCandidate({ candidate }: { candidate: { supportingEvidenceIds: string[] } }) {
        return { confirmedEvidenceIds: candidate.supportingEvidenceIds };
      },
      async generateActions() {
        return { actions: ["inspect memory"] };
      },
    };

    const result = await runInvestigation({
      incident,
      logEvents: cascadeLogs,
      metricEvents: [],
      documents,
      historicalIncidents: [],
      llmProvider: customProvider,
      embeddingProvider: createMockEmbeddingProvider(),
      dependencies: [
        { sourceService: "gateway", targetService: "checkout-service" },
        { sourceService: "checkout-service", targetService: "payment-service" },
      ],
    });

    expect(result.predictions[0]?.rootCause).toBe("memory_leak");
  });

  describe("against a hallucinating LLM provider (proves the evidence-validation safety property)", () => {
    it("drops fabricated evidence IDs from every candidate's citations", async () => {
      const documents = await embeddedDocs();
      const result = await runInvestigation({
        incident,
        logEvents,
        metricEvents,
        documents,
        historicalIncidents: [],
        llmProvider: createHallucinatingLLMProvider({ fabricatedIds: ["DOC-9999", "LOG-999"] }),
        embeddingProvider: createMockEmbeddingProvider(),
      });

      for (const diagnostic of result.candidateDiagnostics) {
        expect(diagnostic.supportingEvidenceIds).not.toContain("DOC-9999");
        expect(diagnostic.supportingEvidenceIds).not.toContain("LOG-999");
        expect(diagnostic.contradictingEvidenceIds).not.toContain("DOC-9999");
        expect(diagnostic.contradictingEvidenceIds).not.toContain("LOG-999");
      }
    });

    it("counts fabricated citations as unsupported, matching the number injected", async () => {
      const documents = await embeddedDocs();
      const fabricatedIds = ["DOC-9999", "LOG-999"];
      const result = await runInvestigation({
        incident,
        logEvents,
        metricEvents,
        documents,
        historicalIncidents: [],
        llmProvider: createHallucinatingLLMProvider({ fabricatedIds }),
        embeddingProvider: createMockEmbeddingProvider(),
      });

      expect(result.candidateDiagnostics[0]?.unsupportedCitationCount).toBe(fabricatedIds.length);
    });

    it("never persists a fabricated evidence ID in the returned Evidence records", async () => {
      const documents = await embeddedDocs();
      const fabricatedIds = ["DOC-9999", "LOG-999"];
      const result = await runInvestigation({
        incident,
        logEvents,
        metricEvents,
        documents,
        historicalIncidents: [],
        llmProvider: createHallucinatingLLMProvider({ fabricatedIds }),
        embeddingProvider: createMockEmbeddingProvider(),
      });

      const persistedSourceIds = result.evidence.map((e) => e.sourceId);
      for (const fabricated of fabricatedIds) {
        expect(persistedSourceIds).not.toContain(fabricated);
      }
    });

    it("does not throw or produce NaN scores when a candidate's citations are entirely fabricated", async () => {
      const documents = await embeddedDocs();
      const result = await runInvestigation({
        incident,
        logEvents,
        metricEvents,
        documents,
        historicalIncidents: [],
        llmProvider: createHallucinatingLLMProvider({ allCitationsFabricated: true }),
        embeddingProvider: createMockEmbeddingProvider(),
      });

      expect(result.candidateDiagnostics[0]?.supportingEvidenceIds).toEqual([]);
      expect(Number.isNaN(result.candidateDiagnostics[0]?.rankingScore)).toBe(false);
      expect(result.predictions[0]?.confidence).toBeGreaterThanOrEqual(0);
    });

    it("filters the verifier's confirmedEvidenceIds down to IDs actually cited by the candidate", async () => {
      const documents = await embeddedDocs();
      const result = await runInvestigation({
        incident,
        logEvents,
        metricEvents,
        documents,
        historicalIncidents: [],
        // The verifier fixture always claims to additionally confirm
        // METRIC-8888, which is never a real cited id -- a real verifier
        // has no legitimate basis to introduce a new citation of its own.
        llmProvider: createHallucinatingLLMProvider({ fabricatedIds: [], fabricatedConfirmedIds: ["METRIC-8888"] }),
        embeddingProvider: createMockEmbeddingProvider(),
      });

      expect(result.candidateDiagnostics[0]?.confirmedEvidenceIds).not.toContain("METRIC-8888");
    });
  });
});
