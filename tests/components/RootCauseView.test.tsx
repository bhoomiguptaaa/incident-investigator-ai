// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { RootCauseView } from "@/components/RootCauseView";
import type { Evidence, Prediction, Recommendation } from "@/lib/types";
import type { EvidenceCatalogItem } from "@/lib/gemini/types";

afterEach(cleanup);

const predictions: Prediction[] = [
  { id: "P1", analysisRunId: "RUN-1", rootCause: "cpu_spike", rank: 1, confidence: 0.62 },
  { id: "P2", analysisRunId: "RUN-1", rootCause: "db_connection_pool_exhaustion", rank: 2, confidence: 0.61 },
];

const evidence: Evidence[] = [
  {
    id: "E1",
    predictionId: "P1",
    sourceType: "log_event",
    sourceId: "L1",
    supportType: "supporting",
  },
  {
    id: "E2",
    predictionId: "P1",
    sourceType: "metric_event",
    sourceId: "M1",
    supportType: "supporting",
  },
  {
    id: "E3",
    predictionId: "P1",
    sourceType: "document",
    sourceId: "DOC-1",
    supportType: "supporting",
  },
  {
    id: "E4",
    predictionId: "P1",
    sourceType: "incident",
    sourceId: "INC-9",
    supportType: "supporting",
  },
  {
    id: "E5",
    predictionId: "P2",
    sourceType: "log_event",
    sourceId: "L2",
    supportType: "contradicting",
  },
];

const catalog: EvidenceCatalogItem[] = [
  { id: "LOG-1", sourceType: "log_event", sourceId: "L1", summary: "cpu saturated on checkout" },
  { id: "METRIC-1", sourceType: "metric_event", sourceId: "M1", summary: "cpu_usage = 0.99" },
  { id: "DOC-1", sourceType: "document", sourceId: "DOC-1", summary: "CPU spike runbook", similarity: 0.82 },
  { id: "INC-1", sourceType: "incident", sourceId: "INC-9", summary: "INC-9: CPU spike", similarity: 0.71 },
  { id: "LOG-2", sourceType: "log_event", sourceId: "L2", summary: "pool healthy", similarity: undefined },
];

const recommendations: Recommendation[] = [
  { id: "R1", analysisRunId: "RUN-1", action: "scale checkout pods", priority: 1 },
  { id: "R2", analysisRunId: "RUN-1", action: "drain overloaded node", priority: 2 },
  { id: "R3", analysisRunId: "RUN-1", action: "add CPU alert", priority: 3 },
];

describe("RootCauseView", () => {
  it("renders the ground truth verdict badge and near-tie warning", () => {
    render(
      <RootCauseView
        predictions={predictions}
        recommendations={[]}
        evidence={[]}
        evidenceCatalog={[]}
        groundTruth="cpu_spike"
      />,
    );
    expect(screen.getByText("Ground truth #1")).toBeTruthy();
    expect(screen.getByText("Low confidence — near tie")).toBeTruthy();
  });

  it("highlights the ground-truth candidate card in green markers", () => {
    const { container } = render(
      <RootCauseView
        predictions={predictions}
        recommendations={[]}
        evidence={[]}
        evidenceCatalog={[]}
        groundTruth="db_connection_pool_exhaustion"
      />,
    );
    const card = container.querySelector('[data-ground-truth="true"]');
    expect(card).toBeTruthy();
    expect(card?.textContent).toContain("db_connection_pool_exhaustion");
    expect(screen.getByText("Ground truth in top-3, not top-1")).toBeTruthy();
  });

  it("expands the top candidate by default, collapses on click, and expands another", async () => {
    const onExpanded = vi.fn();
    const user = userEvent.setup();
    render(
      <RootCauseView
        predictions={predictions}
        recommendations={[]}
        evidence={evidence}
        evidenceCatalog={catalog}
        onExpandedEvidenceChange={onExpanded}
      />,
    );

    const topButton = screen.getByRole("button", { name: /cpu_spike/i });
    expect(topButton.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("cpu saturated on checkout")).toBeTruthy();
    expect(screen.getByText("cpu_usage = 0.99")).toBeTruthy();
    expect(screen.getByText("CPU spike runbook")).toBeTruthy();
    expect(screen.getByText("INC-9: CPU spike")).toBeTruthy();
    expect(screen.getByText("Log lines")).toBeTruthy();
    expect(screen.getByText("Metric anomalies")).toBeTruthy();
    expect(screen.getByText("Runbook citations")).toBeTruthy();
    expect(screen.getByText("Similar incidents")).toBeTruthy();
    expect(onExpanded).toHaveBeenLastCalledWith(
      expect.objectContaining({
        predictionId: "P1",
        evidenceKeys: ["log_event:L1", "metric_event:M1", "document:DOC-1", "incident:INC-9"],
      }),
    );
    expect(onExpanded.mock.calls.at(-1)?.[0].items).toHaveLength(4);

    await user.click(screen.getByRole("button", { name: /db_connection_pool_exhaustion/i }));
    expect(
      screen.getByRole("button", { name: /db_connection_pool_exhaustion/i }).getAttribute("aria-expanded"),
    ).toBe("true");
    expect(onExpanded).toHaveBeenLastCalledWith(
      expect.objectContaining({
        predictionId: "P2",
        evidenceKeys: ["log_event:L2"],
      }),
    );
    expect(screen.getByText("pool healthy")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: /db_connection_pool_exhaustion/i }));
    expect(
      screen.getByRole("button", { name: /db_connection_pool_exhaustion/i }).getAttribute("aria-expanded"),
    ).toBe("false");
  });

  it("renders priority chips with colored styles and interactive checkboxes", async () => {
    const user = userEvent.setup();
    render(
      <RootCauseView
        predictions={predictions}
        recommendations={recommendations}
        evidence={[]}
        evidenceCatalog={[]}
      />,
    );
    const p1 = screen.getByText("P1");
    const p2 = screen.getByText("P2");
    const p3 = screen.getByText("P3");
    expect(p1.className).toContain("red");
    expect(p2.className).toContain("amber");
    expect(p3.className).toContain("blue");

    const checkbox = screen.getByRole("checkbox", { name: /scale checkout pods/i });
    expect((checkbox as HTMLInputElement).checked).toBe(false);
    await user.click(checkbox);
    expect((checkbox as HTMLInputElement).checked).toBe(true);

    const listItem = checkbox.closest("li");
    expect(listItem).toBeTruthy();
    expect(within(listItem as HTMLElement).getByRole("button", { name: /copy action/i })).toBeTruthy();
  });
});
