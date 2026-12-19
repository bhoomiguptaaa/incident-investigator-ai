import { describe, it, expect } from "vitest";
import path from "node:path";
import { readEvaluationReport } from "@/lib/evaluation/report";
import {
  describeReportProvider,
  formatReportProviderSummary,
  getAblationCaptions,
  getDatasetScopeNote,
  getEvaluationNotes,
  getEvaluationTakeaway,
  getFailureRateContext,
  getLatencyContext,
  getModelComparisonRows,
  getModelHeadline,
  getModelSelectionNote,
  getModelTradeoff,
} from "@/lib/evaluation/insights";

const report = readEvaluationReport(path.resolve(import.meta.dirname, "..", "..", "data", "evaluation-report.json"));

function requireReport() {
  if (!report) throw new Error("committed evaluation report is missing or invalid");
  return report;
}

describe("evaluation insights (from the committed report)", () => {
  it("classifies the committed report as a real Gemini run", () => {
    const info = describeReportProvider(requireReport());
    expect(info.kind).toBe("gemini");
    expect(info.label).toBe("Real Gemini API run");
    expect(info.note).toContain("gemini-3.1-flash-lite");
    expect(info.note).toContain("not a general Gemini quality claim");
    expect(info.note).toContain("evaluation-report-mock-216.json");
  });

  it("formats the About provider summary with a single label prefix", () => {
    const info = describeReportProvider(requireReport());
    const summary = formatReportProviderSummary(info);
    expect(summary.startsWith("Real Gemini API run: ")).toBe(true);
    expect(summary.match(/Real Gemini API run:/g)).toHaveLength(1);
    expect(summary).not.toContain("Real Gemini API run: Real Gemini API run");
    expect(summary).toContain("gemini-3.1-flash-lite");
  });

  it("removes unverified model names from displayed evaluation notes", () => {
    const notes = getEvaluationNotes(requireReport());
    const joined = notes.join(" ");
    expect(joined).not.toContain("Gemini 4 Pro");
    // gemini-3.6-flash is a real ID referenced in the repo code/config.
    expect(joined).toContain("gemini-3.6-flash");
  });

  it("classifies a mock-provider report honestly", () => {
    const mockReport = { ...requireReport(), model: "mock", embeddingModel: "mock" };
    const info = describeReportProvider(mockReport);
    expect(info.kind).toBe("mock");
    expect(info.note).toContain("not Gemini diagnostic quality");
  });

  it("headlines gemini-2.5-flash as the top-accuracy model and labels flash-lite's tradeoff", () => {
    const r = requireReport();
    const headline = getModelHeadline(r);
    expect(headline.sameModel).toBe(false);
    expect(headline.topModel).toBe("gemini-2.5-flash");
    expect(headline.topSummary.top1Accuracy).toBe(1);
    expect(headline.primaryModel).toBe("gemini-3.1-flash-lite");
    expect(headline.primarySummary.top1Accuracy).toBeCloseTo(0.5625, 10);

    const note = getModelSelectionNote(r);
    expect(note).toContain("gemini-2.5-flash");
    expect(note).toContain("100.0% Top-1");
    expect(note).toContain("gemini-3.1-flash-lite");
    expect(note).toContain("56.3% Top-1");
    expect(note).toContain("25.0% failure rate");
    expect(note).toContain("higher/separate free-tier quota");
    expect(note).not.toContain("cost/quota-optimized");
    expect(note).toContain("$0.00500");
    expect(note).toContain("$0.00295");
    expect(note).toContain("lib/gemini/pricing.ts");
    expect(note).toContain("gemini-2.5-flash resolved to gemini-3.5-flash-lite in this run");
    expect(note).toContain("$0.00638/investigation");
  });

  it("ablation captions state the real values and the n=16 noise caveat", () => {
    const captions = getAblationCaptions(requireReport());
    expect(captions.a).toContain("56.3%");
    expect(captions.a).toContain("68.8%");
    expect(captions.a).toContain("n=16");
    expect(captions.a).toContain("noise");
    expect(captions.b).toContain("62.5%");
    expect(captions.b).toContain("87.5%");
    expect(captions.b).toContain("noise");
    expect(captions.c).toContain("56.3%");
    expect(captions.c).toContain("75.0%");
    expect(captions.d).toContain("81.3%");
    expect(captions.d).toContain("100.0%");
    expect(captions.d).toContain("13/16");
    expect(captions.d).toContain("16/16");
    expect(captions.d).toContain("clearest gain");
  });

  it("failure-rate and latency callouts cite the real cause and the 60s limit", () => {
    const r = requireReport();
    const failure = getFailureRateContext(r);
    expect(failure).toContain("4 of 16");
    expect(failure).toContain("25.0%");
    expect(failure).toContain("schema");
    expect(failure).toContain("rate-limit retries");
    expect(failure).toContain("gemini-2.5-flash: 9 rate-limit retries totaling 162,995 ms (163s wait)");
    expect(failure).toContain("gemini-3.1-flash-lite: 2 rate-limit retries totaling 82,000 ms (82s wait)");

    const latency = getLatencyContext(r);
    expect(latency).toContain("59.7s");
    expect(latency).toContain("60s");
    expect(latency).toContain("maxDuration");
    expect(latency).toContain("gemini-2.5-flash: 9 rate-limit retries totaling 162,995 ms (163s wait)");
    expect(latency).toContain("gemini-3.1-flash-lite: 2 rate-limit retries totaling 82,000 ms (82s wait)");
  });

  it("dataset scope note explains demo, evaluation, and 216-incident counts", () => {
    const note = getDatasetScopeNote(requireReport());
    expect(note).toContain("5 demo incidents");
    expect(note).toContain("56 synthetic incidents");
    expect(note).toContain("16 held-out test");
    expect(note).toContain("216-incident");
  });

  it("builds model comparison rows only from verified report figures", () => {
    const rows = getModelComparisonRows(requireReport());
    const heuristic = rows.find((row) => row.kind === "heuristic");
    const flash = rows.find((row) => row.model === "gemini-2.5-flash");
    const flashLite = rows.find((row) => row.model === "gemini-3.1-flash-lite");

    expect(heuristic?.top1Accuracy).toBe(0.25);
    expect(heuristic?.estimatedCostPerInvestigationUsd).toBe(0);
    expect(flash?.top1Accuracy).toBe(1);
    expect(flash?.latencyP50Ms).toBe(8121);
    expect(flash?.estimatedCostPerInvestigationUsd).toBeCloseTo(0.0029493, 7);
    expect(flashLite?.top1Accuracy).toBeCloseTo(0.5625, 10);
    expect(flashLite?.latencyP50Ms).toBe(6143);
    expect(flashLite?.failureRate).toBeCloseTo(0.25, 10);
  });

  it("summarizes the flash vs flash-lite vs heuristic tradeoff from the report", () => {
    const tradeoff = getModelTradeoff(requireReport());
    expect(tradeoff.flash?.model).toBe("gemini-2.5-flash");
    expect(tradeoff.flashLite?.model).toBe("gemini-3.1-flash-lite");
    expect(tradeoff.heuristic?.kind).toBe("heuristic");
    expect(tradeoff.note).toContain("gemini-2.5-flash");
    expect(tradeoff.note).toContain("gemini-3.1-flash-lite");
    expect(tradeoff.note).toContain("100.0%");
    expect(tradeoff.note).toContain("56.3%");
    expect(tradeoff.note).toContain("8121ms");
    expect(tradeoff.note).toContain("$0.00295");
    expect(tradeoff.note).toContain("lib/gemini/pricing.ts");
  });

  it("derives a plain-English takeaway from the displayed primary KPI metrics", () => {
    const takeaway = getEvaluationTakeaway(requireReport());
    expect(takeaway).toContain("Top-3 is 75.0%");
    expect(takeaway).toContain("shortlist");
    expect(takeaway).toContain("Top-1 is 56.3%");
    expect(takeaway).toContain("failure rate is 25.0%");
    expect(takeaway).toContain("gemini-3.1-flash-lite");
  });
});
