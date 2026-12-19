// @vitest-environment jsdom
import { describe, it, expect, afterEach } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { PreviousInvestigation } from "@/components/PreviousInvestigation";
import type { AnalysisRun, Evidence, Prediction, Recommendation } from "@/lib/types";

afterEach(cleanup);

const analysisRun: AnalysisRun = {
  id: "RUN-1",
  incidentId: "INC-1",
  model: "mock",
  promptVersion: "v1",
  latencyMs: 42,
  status: "succeeded",
  createdAt: "2026-01-01T00:00:00.000Z",
};

const predictions: Prediction[] = [
  { id: "P1", analysisRunId: "RUN-1", rootCause: "cpu_spike", rank: 2, confidence: 0.4 },
  { id: "P2", analysisRunId: "RUN-1", rootCause: "db_connection_pool_exhaustion", rank: 1, confidence: 0.8 },
];

const recommendations: Recommendation[] = [
  { id: "R1", analysisRunId: "RUN-1", action: "check pool size", priority: 2 },
  { id: "R2", analysisRunId: "RUN-1", action: "inspect connections", priority: 1 },
];

describe("PreviousInvestigation", () => {
  it("renders predictions sorted by rank, not by input order", () => {
    const { container } = render(
      <PreviousInvestigation analysisRun={analysisRun} predictions={predictions} recommendations={[]} />,
    );
    const text = container.textContent ?? "";
    expect(text.indexOf("db_connection_pool_exhaustion")).toBeLessThan(text.indexOf("cpu_spike"));
    expect(text.indexOf("db_connection_pool_exhaustion")).toBeGreaterThanOrEqual(0);
  });

  it("renders recommendations sorted by priority, not by input order", () => {
    render(<PreviousInvestigation analysisRun={analysisRun} predictions={[]} recommendations={recommendations} />);
    const p1 = screen.getByText("P1");
    const item = p1.closest("li");
    expect(item?.textContent).toContain("inspect connections");
    const p2 = screen.getByText("P2");
    expect(p2.closest("li")?.textContent).toContain("check pool size");
  });

  it("renders persisted evidence summaries and similarity after a reload", () => {
    const evidence: Evidence[] = [
      {
        id: "E1",
        predictionId: "P2",
        sourceType: "document",
        sourceId: "DOC-1",
        supportType: "supporting",
        summary: "Connection pool runbook",
        similarity: 0.87,
      },
      {
        id: "E2",
        predictionId: "P2",
        sourceType: "log_event",
        sourceId: "LOG-1",
        supportType: "contradicting",
        summary: "redis cache hit ratio normal",
      },
    ];
    render(
      <PreviousInvestigation
        analysisRun={analysisRun}
        predictions={predictions}
        recommendations={recommendations}
        evidence={evidence}
      />,
    );
    expect(screen.getByText(/mock/)).toBeTruthy();
    expect(screen.getByText("Connection pool runbook")).toBeTruthy();
    expect(screen.getByText(/87% match/)).toBeTruthy();
    expect(screen.getByText("redis cache hit ratio normal")).toBeTruthy();
  });

  it("shows the model name and the older-run note when a run has no persisted evidence rows", () => {
    render(<PreviousInvestigation analysisRun={analysisRun} predictions={predictions} recommendations={recommendations} />);
    expect(screen.getByText(/mock/)).toBeTruthy();
    // Only the default-expanded top candidate renders evidence content.
    expect(screen.getAllByText(/No persisted evidence rows for this prediction/).length).toBe(1);
  });

  it("omits the recommendations section entirely when there are none", () => {
    render(<PreviousInvestigation analysisRun={analysisRun} predictions={predictions} recommendations={[]} />);
    expect(screen.queryByText("Recommended actions")).toBeNull();
  });
});
