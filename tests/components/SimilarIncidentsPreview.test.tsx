// @vitest-environment jsdom
import { describe, it, expect, afterEach } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { SimilarIncidentsPreview } from "@/components/SimilarIncidentsPreview";
import type { SimilarIncident } from "@/lib/retrieval/similar-incidents";

const originalDemo = process.env.DEMO_MODE;

afterEach(() => {
  cleanup();
  if (originalDemo !== undefined) process.env.DEMO_MODE = originalDemo;
  else delete process.env.DEMO_MODE;
});

const sampleSimilar: SimilarIncident[] = [
  {
    incident: {
      id: "INC-01-0001",
      title: "Database connection pool exhausted on postgres",
      severity: "sev1",
      status: "investigating",
      startedAt: "2026-01-01T10:00:00.000Z",
      resolvedAt: null,
      rootCauseTruth: "db_connection_pool_exhaustion",
      affectedServices: ["payment-service", "postgres"],
      ownerId: null,
    },
    similarity: 0.712,
  },
];

describe("SimilarIncidentsPreview", () => {
  it("shows the mock embeddings tag under Similar historical incidents in DEMO_MODE", () => {
    process.env.DEMO_MODE = "true";
    render(<SimilarIncidentsPreview similar={sampleSimilar} />);
    expect(screen.getByRole("heading", { name: "Similar historical incidents" })).toBeTruthy();
    expect(screen.getByText("mock embeddings")).toBeTruthy();
  });

  it("shows the mock embeddings tag when mockEmbeddings={true} even outside DEMO_MODE", () => {
    delete process.env.DEMO_MODE;
    render(<SimilarIncidentsPreview similar={sampleSimilar} mockEmbeddings />);
    expect(screen.getByText("mock embeddings")).toBeTruthy();
  });

  it("hides the mock embeddings tag when non-mock embeddings are explicitly confirmed", () => {
    process.env.DEMO_MODE = "true";
    render(<SimilarIncidentsPreview similar={sampleSimilar} mockEmbeddings={false} />);
    expect(screen.queryByText("mock embeddings")).toBeNull();
  });
});
