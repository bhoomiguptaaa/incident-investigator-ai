import { describe, it, expect } from "vitest";
import { withEvidenceDetail } from "@/lib/investigation/persist-result";
import { buildEvidenceCatalogFromEvidence } from "@/lib/investigation/persisted-evidence";
import type { Evidence } from "@/lib/types";

const evidence: Evidence[] = [
  { id: "E1", predictionId: "P1", sourceType: "log_event", sourceId: "LOG-1", supportType: "supporting" },
  { id: "E2", predictionId: "P1", sourceType: "document", sourceId: "DOC-1", supportType: "supporting" },
];

const catalog = [
  { id: "LOG-1", sourceType: "log_event" as const, sourceId: "LOG-1", summary: "postgres connection pool exhausted" },
  { id: "DOC-1", sourceType: "document" as const, sourceId: "DOC-1", summary: "Connection pool runbook", similarity: 0.87 },
];

describe("evidence detail persistence", () => {
  it("attaches catalog summary and similarity to evidence rows before saving", () => {
    const enriched = withEvidenceDetail(evidence, catalog);
    expect(enriched[0]).toMatchObject({ summary: "postgres connection pool exhausted" });
    expect(enriched[0]?.similarity).toBeUndefined();
    expect(enriched[1]).toMatchObject({ summary: "Connection pool runbook", similarity: 0.87 });
  });

  it("rebuilds displayable catalog detail from persisted evidence rows after a reload", () => {
    const enriched = withEvidenceDetail(evidence, catalog);
    const rebuilt = buildEvidenceCatalogFromEvidence(enriched);
    expect(rebuilt).toHaveLength(2);
    expect(rebuilt.find((item) => item.sourceId === "LOG-1")?.summary).toBe("postgres connection pool exhausted");
    expect(rebuilt.find((item) => item.sourceId === "DOC-1")?.similarity).toBe(0.87);
  });

  it("falls back to a placeholder for old evidence rows that never stored a summary", () => {
    const rebuilt = buildEvidenceCatalogFromEvidence(evidence);
    expect(rebuilt.every((item) => item.summary === "(evidence detail unavailable)")).toBe(true);
  });
});
