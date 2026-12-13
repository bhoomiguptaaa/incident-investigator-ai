import { describe, it, expect } from "vitest";
import { estimateTokenCostUsd, getModelPricing } from "@/lib/gemini/pricing";

describe("Gemini token cost estimation", () => {
  it("computes USD cost for non-thinking Gemini 2.5 Flash calls", () => {
    const cost = estimateTokenCostUsd("gemini-2.5-flash", {
      promptTokens: 1_000_000,
      completionTokens: 1_000_000,
      thinkingTokens: 0,
      totalTokens: 2_000_000,
    });
    expect(cost).toBeCloseTo(0.15 + 0.6, 6);
  });

  it("bills thinking tokens at the thinking/output rate", () => {
    const cost = estimateTokenCostUsd("gemini-3.6-flash", {
      promptTokens: 1000,
      completionTokens: 200,
      thinkingTokens: 800,
      totalTokens: 2000,
    });
    const expected = (1000 / 1_000_000) * 0.75 + (1000 / 1_000_000) * 3.75;
    expect(cost).toBeCloseTo(expected, 10);
  });

  it("bills gemini-3.1-flash-lite at $0.25/1M input and $1.50/1M output", () => {
    const cost = estimateTokenCostUsd("gemini-3.1-flash-lite", {
      promptTokens: 1_000_000,
      completionTokens: 500_000,
      thinkingTokens: 500_000,
      totalTokens: 2_000_000,
    });
    expect(cost).toBeCloseTo(0.25 + 1.5, 6);
  });

  it("returns zero cost for mock, heuristic-baseline, and unknown models", () => {
    expect(getModelPricing("heuristic-baseline")?.inputPer1MTokensUsd).toBe(0);
    expect(
      estimateTokenCostUsd("heuristic-baseline", { promptTokens: 1000, completionTokens: 500, thinkingTokens: 0, totalTokens: 1500 }),
    ).toBe(0);
    expect(
      estimateTokenCostUsd("unknown-model", { promptTokens: 1000, completionTokens: 500, thinkingTokens: 0, totalTokens: 1500 }),
    ).toBe(0);
  });
});
