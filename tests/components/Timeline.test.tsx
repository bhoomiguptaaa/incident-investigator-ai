// @vitest-environment jsdom
import { describe, it, expect, afterEach } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Timeline } from "@/components/Timeline";
import { IncidentEvidenceProvider } from "@/components/IncidentEvidenceContext";
import type { TimelineEntry } from "@/lib/investigation/timeline";

afterEach(cleanup);

const base = "2026-01-01T10:00:00.000Z";

function at(seconds: number): string {
  return new Date(new Date(base).getTime() + seconds * 1000).toISOString();
}

const entries: TimelineEntry[] = [
  { id: "L1", kind: "log", timestamp: at(0), service: "gateway", level: "info", template: "request completed", count: 1 },
  { id: "L2", kind: "log", timestamp: at(30), service: "gateway", level: "warn", template: "retry backoff", count: 1 },
  { id: "L3", kind: "log", timestamp: at(60), service: "postgres", level: "error", template: "connection pool exhausted", count: 1 },
  { id: "M1", kind: "metric", timestamp: at(0), service: "postgres", metric: "active_connections", value: 20 },
  { id: "M2", kind: "metric", timestamp: at(30), service: "postgres", metric: "active_connections", value: 95 },
  { id: "M3", kind: "metric", timestamp: at(60), service: "postgres", metric: "active_connections", value: 40 },
];

describe("Timeline explorer", () => {
  it("hides INFO rows by default and shows them after turning off anomalies-only", async () => {
    const user = userEvent.setup();
    render(<Timeline entries={entries} />);

    expect(screen.queryByText("request completed")).toBeNull();
    expect(screen.getByText("retry backoff")).toBeTruthy();
    expect(screen.getByText("connection pool exhausted")).toBeTruthy();

    const toggle = screen.getByLabelText(/Anomalies \/ warnings only/);
    expect((toggle as HTMLInputElement).checked).toBe(true);
    await user.click(toggle);

    expect(screen.getByText("request completed")).toBeTruthy();
  });

  it("filters by service and level pills", async () => {
    const user = userEvent.setup();
    render(<Timeline entries={entries} />);

    // All buckets start selected; turn WARN and METRIC off to leave only ERROR.
    await user.click(screen.getByRole("button", { name: "WARN" }));
    await user.click(screen.getByRole("button", { name: "METRIC" }));
    expect(screen.queryByText("retry backoff")).toBeNull();
    expect(screen.getByText("connection pool exhausted")).toBeTruthy();

    // Re-enable them and filter by service.
    await user.click(screen.getByRole("button", { name: "WARN" }));
    await user.click(screen.getByRole("button", { name: "METRIC" }));
    await user.click(screen.getByRole("button", { name: "gateway" }));
    expect(screen.getByText("retry backoff")).toBeTruthy();
    expect(screen.queryByText("connection pool exhausted")).toBeNull();
  });

  it("collapses repeated consecutive metric rows and expands on click", async () => {
    const user = userEvent.setup();
    render(<Timeline entries={entries} />);

    expect(screen.getByText("active_connections")).toBeTruthy();
    expect(screen.getByText("×3")).toBeTruthy();
    expect(screen.getByText(/min 20 · max 95 · latest 40/)).toBeTruthy();
    expect(screen.getByText(/\+0:00 – \+1:00/)).toBeTruthy();

    const expand = screen.getByRole("button", { name: /Expand 3 repeated rows/ });
    await user.click(expand);
    const rows = screen.getAllByText(/active_connections/);
    expect(rows.length).toBeGreaterThan(1);
    expect(screen.getAllByText(/= 20|= 95|= 40/).length).toBe(3);
  });

  it("highlights cited rows with a Cited badge and relative timestamps", () => {
    const { container } = render(
      <Timeline
        entries={entries}
        highlight={{ predictionId: "P1", evidenceKeys: ["log_event:L2"] }}
      />,
    );
    const cited = container.querySelectorAll('[data-cited="true"]');
    expect(cited).toHaveLength(1);
    expect(within(cited[0] as HTMLElement).getByText("Cited")).toBeTruthy();
    expect(cited[0]?.textContent).toContain("retry backoff");

    expect(screen.getAllByText("+0:00").length).toBeGreaterThan(0);
    expect(screen.getAllByText("+0:30").length).toBeGreaterThan(0);
    expect(screen.getAllByTitle(/UTC/).length).toBeGreaterThan(0);
  });

  it("reads the expanded candidate evidence from the shared incident context", () => {
    const { container } = render(
      <IncidentEvidenceProvider>
        <Timeline entries={entries} />
      </IncidentEvidenceProvider>,
    );
    expect(container.querySelectorAll('[data-cited="true"]')).toHaveLength(0);
  });

  it("paginates large timelines instead of rendering every group", () => {
    const many: TimelineEntry[] = Array.from({ length: 120 }, (_, index) => ({
      id: `L${index}`,
      kind: "log" as const,
      timestamp: at(index * 10),
      service: "gateway",
      level: "warn" as const,
      template: `warning ${index}`,
      count: 1,
    }));
    render(<Timeline entries={many} />);
    expect(screen.getByText("warning 0")).toBeTruthy();
    expect(screen.queryByText("warning 60")).toBeNull();
    expect(screen.getByRole("button", { name: "Show 50 more" })).toBeTruthy();
  });
});
