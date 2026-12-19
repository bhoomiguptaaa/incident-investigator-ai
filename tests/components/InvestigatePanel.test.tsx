// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { InvestigatePanel } from "@/components/InvestigatePanel";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response;
}

const successBody = {
  analysisRun: { id: "RUN-1", incidentId: "INC-1", model: "mock", promptVersion: "v1", latencyMs: 5, status: "succeeded", createdAt: "2026-01-01T00:00:00.000Z" },
  predictions: [{ id: "P1", analysisRunId: "RUN-1", rootCause: "db_connection_pool_exhaustion", rank: 1, confidence: 0.8 }],
  evidence: [{ id: "E1", predictionId: "P1", sourceType: "log_event", sourceId: "L1", supportType: "supporting" }],
  recommendations: [{ id: "R1", analysisRunId: "RUN-1", action: "inspect connections", priority: 1 }],
  evidenceCatalog: [{ id: "LOG-1", sourceType: "log_event", sourceId: "L1", summary: "postgres connection pool exhausted" }],
  finalRootCause: "db_connection_pool_exhaustion",
};

describe("InvestigatePanel", () => {
  it("shows an idle 'Investigate' button before anything is run", () => {
    render(<InvestigatePanel incidentId="INC-1" />);
    expect(screen.getByRole("button", { name: "Investigate" })).toBeTruthy();
  });

  it("on success, renders the final root cause, ranked candidates, and recommendations", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(successBody));
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();

    render(<InvestigatePanel incidentId="INC-1" />);
    await user.click(screen.getByRole("button", { name: "Investigate" }));

    // "db_connection_pool_exhaustion" legitimately appears twice: once in
    // the "Final root cause" banner, once in the ranked candidate list.
    await waitFor(() => expect(screen.getAllByText("db_connection_pool_exhaustion").length).toBeGreaterThanOrEqual(2));
    expect(fetchMock).toHaveBeenCalledWith("/api/incidents/INC-1/investigate", { method: "POST" });
    expect(screen.getByText("inspect connections")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Re-investigate" })).toBeTruthy();
    expect(screen.getByText("Mock provider")).toBeTruthy();
  });

  it("labels the button 'Re-investigate' when a previous run exists", () => {
    render(<InvestigatePanel incidentId="INC-1" hasPreviousRun />);
    expect(screen.getByRole("button", { name: "Re-investigate" })).toBeTruthy();
  });

  it("shows a friendly rate-limit message on a 429, not a raw error dump", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse({ error: "Rate limit exceeded. Try again shortly." }, 429)));
    const user = userEvent.setup();

    render(<InvestigatePanel incidentId="INC-1" />);
    await user.click(screen.getByRole("button", { name: "Investigate" }));

    await waitFor(() => expect(screen.getByText(/Rate limit exceeded/)).toBeTruthy());
  });

  it("shows a network-error message when fetch itself throws without calling fallback", async () => {
    const fetchMock = vi.fn().mockRejectedValue(new TypeError("network down"));
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();

    render(<InvestigatePanel incidentId="INC-1" />);
    await user.click(screen.getByRole("button", { name: "Investigate" }));

    await waitFor(() => expect(screen.getByText(/Network error/)).toBeTruthy());
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("only ever renders evidence citations that exist in the returned evidence catalog", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse(successBody)));
    const user = userEvent.setup();

    render(<InvestigatePanel incidentId="INC-1" />);
    await user.click(screen.getByRole("button", { name: "Investigate" }));

    await waitFor(() => expect(screen.getAllByText("db_connection_pool_exhaustion").length).toBeGreaterThanOrEqual(1));
    // The evidence catalog's own summary text is what a real citation renders as.
    expect(screen.getByText(/postgres connection pool exhausted/)).toBeTruthy();
  });

  it("streams NDJSON events and shows each investigation stage progressively", async () => {
    const streamBody = [
      JSON.stringify({
        type: "telemetry",
        incidentId: "INC-1",
        logEventCount: 12,
        metricEventCount: 8,
        anomalyCount: 2,
        summary: "incident summary",
      }),
      JSON.stringify({
        type: "context",
        incidentId: "INC-1",
        retrievedDocuments: 3,
        similarIncidents: 1,
        evidenceCatalogSize: 9,
        rootCauseServices: [{ service: "postgres", score: 5, rank: 1 }],
      }),
      JSON.stringify({
        type: "hypotheses",
        incidentId: "INC-1",
        hypotheses: [{ rootCause: "db_connection_pool_exhaustion", confidence: 0.8, rank: 1, supportingEvidenceIds: ["LOG-1"], contradictingEvidenceIds: [] }],
        citations: [{ rootCause: "db_connection_pool_exhaustion", supportType: "supporting", sourceType: "log_event", sourceId: "L1", summary: "postgres connection pool exhausted" }],
      }),
      JSON.stringify({ type: "final", incidentId: "INC-1", report: successBody }),
    ].join("\n") + "\n";
    const encoder = new TextEncoder();
    const chunks = [streamBody.slice(0, 80), streamBody.slice(80)];
    const streamResponse = {
      ok: true,
      status: 200,
      body: {
        getReader() {
          let index = 0;
          return {
            async read() {
              if (index >= chunks.length) return { done: true, value: undefined };
              const value = encoder.encode(chunks[index]);
              index += 1;
              return { done: false, value };
            },
          };
        },
      },
    } as unknown as Response;
    const fetchMock = vi.fn().mockResolvedValue(streamResponse);
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();

    render(<InvestigatePanel incidentId="INC-1" />);
    await user.click(screen.getByRole("button", { name: "Investigate" }));

    await waitFor(() => expect(screen.getAllByText("db_connection_pool_exhaustion").length).toBeGreaterThanOrEqual(2));
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/incidents/INC-1/investigate/stream",
      expect.objectContaining({ method: "POST", signal: expect.any(AbortSignal) }),
    );
    expect(screen.getByText("Retrieving runbooks")).toBeTruthy();
    expect(screen.getByText("Ranking causes")).toBeTruthy();
    expect(screen.getByText("Verifying evidence")).toBeTruthy();
    expect(screen.getByText("Telemetry summary & anomaly filtering")).toBeTruthy();
    expect(screen.getByText("Retrieval & topology context")).toBeTruthy();
    expect(screen.getByText("Ranked root-cause hypotheses & evidence citations")).toBeTruthy();
  });

  it("shows a graceful error when the stream emits an error event, without calling the JSON fallback", async () => {
    const errorBody = JSON.stringify({
      type: "error",
      incidentId: "INC-1",
      code: "upstream",
      error: "Investigation failed due to an upstream provider error.",
    }) + "\n";
    const encoder = new TextEncoder();
    const streamResponse = {
      ok: true,
      status: 200,
      body: {
        getReader() {
          let sent = false;
          return {
            async read() {
              if (sent) return { done: true, value: undefined };
              sent = true;
              return { done: false, value: encoder.encode(errorBody) };
            },
          };
        },
      },
    } as unknown as Response;
    const fetchMock = vi.fn().mockResolvedValue(streamResponse);
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();

    render(<InvestigatePanel incidentId="INC-1" />);
    await user.click(screen.getByRole("button", { name: "Investigate" }));

    await waitFor(() => expect(screen.getByText(/upstream provider error/i)).toBeTruthy());
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("marks the active progress step as failed when a stream error arrives", async () => {
    const streamBody = [
      JSON.stringify({
        type: "telemetry",
        incidentId: "INC-1",
        logEventCount: 12,
        metricEventCount: 8,
        anomalyCount: 2,
        summary: "incident summary",
      }),
      JSON.stringify({
        type: "context",
        incidentId: "INC-1",
        retrievedDocuments: 3,
        similarIncidents: 1,
        evidenceCatalogSize: 9,
        rootCauseServices: [{ service: "postgres", score: 5, rank: 1 }],
      }),
      JSON.stringify({
        type: "error",
        incidentId: "INC-1",
        code: "upstream",
        error: "Investigation failed due to an upstream provider error.",
      }),
    ].join("\n") + "\n";
    const encoder = new TextEncoder();
    const streamResponse = {
      ok: true,
      status: 200,
      body: {
        getReader() {
          let sent = false;
          return {
            async read() {
              if (sent) return { done: true, value: undefined };
              sent = true;
              return { done: false, value: encoder.encode(streamBody) };
            },
          };
        },
      },
    } as unknown as Response;
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(streamResponse));
    const user = userEvent.setup();

    render(<InvestigatePanel incidentId="INC-1" />);
    await user.click(screen.getByRole("button", { name: "Investigate" }));

    await waitFor(() => expect(screen.getByText(/upstream provider error/i)).toBeTruthy());
    const failed = document.querySelector('[data-failed="true"]');
    expect(failed?.textContent).toContain("Ranking causes");
    expect(failed?.className).toContain("text-red-300");
  });

  it("ignores keepalive events and completes cleanly when final arrives", async () => {
    const streamBody = [
      JSON.stringify({
        type: "telemetry",
        incidentId: "INC-1",
        logEventCount: 12,
        metricEventCount: 8,
        anomalyCount: 2,
        summary: "incident summary",
      }),
      JSON.stringify({
        type: "keepalive",
        incidentId: "INC-1",
        timestamp: "2026-01-01T00:00:05.000Z",
      }),
      JSON.stringify({ type: "final", incidentId: "INC-1", report: successBody }),
    ].join("\n") + "\n";
    const encoder = new TextEncoder();
    const streamResponse = {
      ok: true,
      status: 200,
      body: {
        getReader() {
          let sent = false;
          return {
            async read() {
              if (sent) return { done: true, value: undefined };
              sent = true;
              return { done: false, value: encoder.encode(streamBody) };
            },
            async cancel() {},
          };
        },
      },
    } as unknown as Response;
    const fetchMock = vi.fn().mockResolvedValue(streamResponse);
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();

    render(<InvestigatePanel incidentId="INC-1" />);
    await user.click(screen.getByRole("button", { name: "Investigate" }));

    await waitFor(() => expect(screen.getAllByText("db_connection_pool_exhaustion").length).toBeGreaterThanOrEqual(2));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("aborts cleanly on client timeout without calling /investigate fallback and marks the active stage failed", async () => {
    const encoder = new TextEncoder();
    const initialChunks = [
      JSON.stringify({
        type: "telemetry",
        incidentId: "INC-1",
        logEventCount: 12,
        metricEventCount: 8,
        anomalyCount: 2,
        summary: "incident summary",
      }),
      JSON.stringify({
        type: "context",
        incidentId: "INC-1",
        retrievedDocuments: 3,
        similarIncidents: 1,
        evidenceCatalogSize: 9,
        rootCauseServices: [{ service: "postgres", score: 5, rank: 1 }],
      }),
      JSON.stringify({
        type: "hypotheses",
        incidentId: "INC-1",
        hypotheses: [{ rootCause: "db_connection_pool_exhaustion", confidence: 0.8, rank: 1, supportingEvidenceIds: ["LOG-1"], contradictingEvidenceIds: [] }],
        citations: [{ rootCause: "db_connection_pool_exhaustion", supportType: "supporting", sourceType: "log_event", sourceId: "L1", summary: "postgres connection pool exhausted" }],
      }),
    ].join("\n") + "\n";

    let readerCancelled = false;
    const streamResponse = {
      ok: true,
      status: 200,
      body: {
        getReader() {
          let sentInitial = false;
          return {
            async read() {
              if (!sentInitial) {
                sentInitial = true;
                return { done: false, value: encoder.encode(initialChunks) };
              }
              // Hang indefinitely until the client timeout fires.
              return new Promise<ReadableStreamReadResult<Uint8Array>>(() => {});
            },
            async cancel() {
              readerCancelled = true;
            },
          };
        },
      },
    } as unknown as Response;

    const fetchMock = vi.fn().mockResolvedValue(streamResponse);
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();

    render(<InvestigatePanel incidentId="INC-1" streamTimeoutMs={40} />);
    await user.click(screen.getByRole("button", { name: "Investigate" }));

    await waitFor(() => expect(screen.getByText(/timed out/i)).toBeTruthy());
    // Must never kick off a second POST /api/incidents/:id/investigate call.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/incidents/INC-1/investigate/stream",
      expect.objectContaining({ method: "POST" }),
    );
    expect(readerCancelled).toBe(true);
    expect(screen.queryByText(/Working on the next stage/)).toBeNull();
    expect(screen.getByRole("button", { name: "Investigate" })).toBeTruthy();

    const failed = document.querySelector('[data-failed="true"]');
    expect(failed?.textContent).toContain("Verifying evidence");
    expect(failed?.className).toContain("text-red-300");
  });

  it("does not trigger a second /investigate call when the stream drops mid-flight", async () => {
    const encoder = new TextEncoder();
    const firstChunk = JSON.stringify({
      type: "telemetry",
      incidentId: "INC-1",
      logEventCount: 12,
      metricEventCount: 8,
      anomalyCount: 2,
      summary: "incident summary",
    }) + "\n";

    const streamResponse = {
      ok: true,
      status: 200,
      body: {
        getReader() {
          let step = 0;
          return {
            async read() {
              if (step === 0) {
                step += 1;
                return { done: false, value: encoder.encode(firstChunk) };
              }
              throw new TypeError("ERR_TIMED_OUT");
            },
            async cancel() {},
          };
        },
      },
    } as unknown as Response;

    const fetchMock = vi.fn().mockResolvedValue(streamResponse);
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();

    render(<InvestigatePanel incidentId="INC-1" />);
    await user.click(screen.getByRole("button", { name: "Investigate" }));

    await waitFor(() => expect(screen.getByText(/timed out/i)).toBeTruthy());
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const failed = document.querySelector('[data-failed="true"]');
    expect(failed?.textContent).toContain("Retrieving runbooks");
  });
});
