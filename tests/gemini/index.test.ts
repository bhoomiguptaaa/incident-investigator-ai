import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  getLLMProvider,
  getEmbeddingProvider,
  resetProvidersForTests,
  isGeminiTransientError,
  getGeminiFallbackReason,
} from "@/lib/gemini/index";

function statusResponse(status: number, body = "upstream unavailable"): Response {
  return {
    ok: false,
    status,
    headers: new Headers(),
    text: async () => body,
  } as Response;
}

describe("provider factory", () => {
  const originalKey = process.env.GEMINI_API_KEY;
  const originalDemo = process.env.DEMO_MODE;

  beforeEach(() => {
    resetProvidersForTests();
    delete process.env.GEMINI_API_KEY;
    delete process.env.DEMO_MODE;
  });

  afterEach(() => {
    if (originalKey) process.env.GEMINI_API_KEY = originalKey;
    else delete process.env.GEMINI_API_KEY;
    if (originalDemo !== undefined) process.env.DEMO_MODE = originalDemo;
    else delete process.env.DEMO_MODE;
    vi.unstubAllGlobals();
    resetProvidersForTests();
  });

  it("defaults to the mock LLM and embedding providers with no GEMINI_API_KEY", () => {
    expect(getLLMProvider().name).toBe("mock");
    expect(getEmbeddingProvider().name).toBe("mock");
  });

  it("uses the real Gemini providers once GEMINI_API_KEY is set", () => {
    process.env.GEMINI_API_KEY = "test-key";
    expect(getLLMProvider().name).toBe("gemini");
    expect(getEmbeddingProvider().name).toBe("gemini");
  });

  it("caches provider instances across calls", () => {
    expect(getLLMProvider()).toBe(getLLMProvider());
    expect(getEmbeddingProvider()).toBe(getEmbeddingProvider());
  });

  it("classifies 503, 5xx, timeout, and network errors as transient with clear reasons", () => {
    const unavailable = new Error("Gemini generateContent failed with status 503");
    expect(isGeminiTransientError(unavailable)).toBe(true);
    expect(getGeminiFallbackReason(unavailable)).toBe("Gemini 503 — fell back to mock");
    expect(getGeminiFallbackReason(new Error("Gemini generateContent failed with status 500"))).toBe(
      "Gemini 500 — fell back to mock",
    );
    expect(getGeminiFallbackReason(new Error("Gemini generateContent timed out after 12000ms"))).toBe(
      "Gemini timeout — fell back to mock",
    );
    expect(getGeminiFallbackReason(new Error("fetch failed: ECONNRESET"))).toBe(
      "Gemini network error — fell back to mock",
    );
  });

  it("falls back to the mock provider on a Gemini 503 in DEMO_MODE and keeps the fallback reason", async () => {
    process.env.GEMINI_API_KEY = "test-key";
    process.env.DEMO_MODE = "true";
    const fetchMock = vi.fn().mockResolvedValue(statusResponse(503));
    vi.stubGlobal("fetch", fetchMock);

    const provider = getLLMProvider();
    const input = {
      incidentSummary: "redis unavailable cache connection error",
      evidenceCatalog: [
        {
          id: "LOG-1",
          sourceType: "log_event" as const,
          sourceId: "L1",
          summary: "redis unavailable cache connection error",
        },
      ],
      maxCandidates: 3,
    };

    const result = await provider.generateCandidates(input);
    expect(result.candidates.length).toBeGreaterThan(0);
    expect(provider.name).toBe("mock");
    expect(provider.fallbackReason).toBe("Gemini 503 — fell back to mock");

    // Subsequent calls go straight to the mock provider instead of retrying live.
    const callsAfterFallback = fetchMock.mock.calls.length;
    await provider.generateCandidates(input);
    expect(fetchMock.mock.calls.length).toBe(callsAfterFallback);
  });

  it("stays strict outside DEMO_MODE (no mock fallback on 503)", async () => {
    process.env.GEMINI_API_KEY = "test-key";
    const fetchMock = vi.fn().mockResolvedValue(statusResponse(503));
    vi.stubGlobal("fetch", fetchMock);

    const provider = getLLMProvider();
    await expect(
      provider.generateCandidates({ incidentSummary: "x", evidenceCatalog: [], maxCandidates: 1 }),
    ).rejects.toThrow(/503/);
    expect(provider.name).toBe("gemini");
    expect(provider.fallbackReason).toBeUndefined();
  });

  it("falls back on timeout in DEMO_MODE too", async () => {
    process.env.GEMINI_API_KEY = "test-key";
    process.env.DEMO_MODE = "true";
    const fetchMock = vi.fn().mockRejectedValue(new Error("Gemini generateContent timed out after 12000ms"));
    vi.stubGlobal("fetch", fetchMock);

    const embeddingProvider = getEmbeddingProvider();
    const vectors = await embeddingProvider.embed(["redis cache outage", "postgres connection pool"]);
    expect(vectors).toHaveLength(2);
    expect(embeddingProvider.name).toBe("mock");
    expect(embeddingProvider.fallbackReason).toBe("Gemini timeout — fell back to mock");
  });
});
