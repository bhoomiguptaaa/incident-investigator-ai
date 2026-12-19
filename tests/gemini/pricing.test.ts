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

  it("reproduces the committed per-investigation estimates for both Gemini arms", () => {
    const flashLite = estimateTokenCostUsd("gemini-3.1-flash-lite", {
      promptTokens: 17442.9375,
      completionTokens: 424.5,
      thinkingTokens: 0,
      totalTokens: 17867.4375,
    });
    const flash = estimateTokenCostUsd("gemini-2.5-flash", {
      promptTokens: 18191.25,
      completionTokens: 367.6875,
      thinkingTokens: 0,
      totalTokens: 18558.9375,
    });
    expect(flashLite).toBeCloseTo(0.004997484375, 10);
    expect(flash).toBeCloseTo(0.0029493, 7);
    expect(flashLite).toBeGreaterThan(flash);
  });

  it("prices the reported gemini-3.5-flash-lite backend separately from the gemini-2.5-flash request key", () => {
    expect(getModelPricing("gemini-2.5-flash")?.inputPer1MTokensUsd).toBe(0.15);
    expect(getModelPricing("gemini-2.5-flash")?.outputPer1MTokensUsd).toBe(0.6);
    expect(getModelPricing("gemini-3.5-flash-lite")?.inputPer1MTokensUsd).toBe(0.3);
    expect(getModelPricing("gemini-3.5-flash-lite")?.outputPer1MTokensUsd).toBe(2.5);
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
