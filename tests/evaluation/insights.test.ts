import { describe, it, expect } from "vitest";
import path from "node:path";
import { readEvaluationReport } from "@/lib/evaluation/report";
import {
  describeReportProvider,
  getAblationCaptions,
  getDatasetScopeNote,
  getFailureRateContext,
  getLatencyContext,
  getModelHeadline,
  getModelSelectionNote,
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

    const latency = getLatencyContext(r);
    expect(latency).toContain("59.7s");
    expect(latency).toContain("60s");
    expect(latency).toContain("maxDuration");
  });

  it("dataset scope note explains demo, evaluation, and 216-incident counts", () => {
    const note = getDatasetScopeNote(requireReport());
    expect(note).toContain("5 demo incidents");
    expect(note).toContain("56 synthetic incidents");
    expect(note).toContain("16 held-out test");
    expect(note).toContain("216-incident");
  });
});
