import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { getLLMProvider, getEmbeddingProvider, resetProvidersForTests } from "@/lib/gemini/index";

describe("demo-mode Gemini quota fallback", () => {
  const originalKey = process.env.GEMINI_API_KEY;
  const originalDemo = process.env.DEMO_MODE;
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    delete process.env.GEMINI_API_KEY;
    delete process.env.DEMO_MODE;
    resetProvidersForTests();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    if (originalKey !== undefined) process.env.GEMINI_API_KEY = originalKey;
    else delete process.env.GEMINI_API_KEY;
    if (originalDemo !== undefined) process.env.DEMO_MODE = originalDemo;
    else delete process.env.DEMO_MODE;
    resetProvidersForTests();
    vi.restoreAllMocks();
  });

  function quotaCappedFetch() {
    return vi.fn().mockResolvedValue({
      ok: false,
      status: 429,
      text: async () => "RESOURCE_EXHAUSTED: quota exceeded",
      headers: new Headers({ "retry-after": "999" }),
    }) as unknown as typeof fetch;
  }

  const evidenceCatalog = [
    {
      id: "LOG-1",
      sourceType: "log_event" as const,
      sourceId: "L1",
      summary: "connection pool limit reached, connection timeout",
    },
  ];

  it("falls back to the mock LLM provider when live Gemini returns 429 in demo mode", async () => {
    process.env.GEMINI_API_KEY = "test-key";
    process.env.DEMO_MODE = "true";
    globalThis.fetch = quotaCappedFetch();
    resetProvidersForTests();
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});

    const provider = getLLMProvider();
    expect(provider.name).toBe("gemini");

    const result = await provider.generateCandidates({
      incidentSummary: "connection pool limit reached",
      evidenceCatalog,
      maxCandidates: 3,
    });
    expect(result.candidates.length).toBeGreaterThan(0);
    expect(result.candidates[0]?.rootCause).toBe("db_connection_pool_exhaustion");
  });

  it("falls back to the mock embedding provider when live Gemini embeddings return 429 in demo mode", async () => {
    process.env.GEMINI_API_KEY = "test-key";
    process.env.DEMO_MODE = "true";
    globalThis.fetch = quotaCappedFetch();
    resetProvidersForTests();
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});

    const embeddings = await getEmbeddingProvider().embed(["connection pool"]);
    expect(embeddings).toHaveLength(1);
    expect(embeddings[0]).toHaveLength(768);
  });

  it("does NOT fall back when DEMO_MODE is off (quota error still surfaces)", async () => {
    process.env.GEMINI_API_KEY = "test-key";
    globalThis.fetch = quotaCappedFetch();
    resetProvidersForTests();
    vi.spyOn(console, "error").mockImplementation(() => {});

    await expect(
      getLLMProvider().generateCandidates({
        incidentSummary: "connection pool limit reached",
        evidenceCatalog,
        maxCandidates: 3,
      }),
    ).rejects.toThrow(/429/);
  });

  it("falls back immediately on TimeoutError/AbortError in DEMO_MODE without 3x retries and reuses mock across stages", async () => {
    process.env.GEMINI_API_KEY = "test-key";
    process.env.DEMO_MODE = "true";
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const fetchMock = vi
      .fn()
      .mockRejectedValue(new DOMException("The operation was aborted due to timeout", "TimeoutError"));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    resetProvidersForTests();

    const provider = getLLMProvider();
    const candidatesResult = await provider.generateCandidates({
      incidentSummary: "redis unavailable cache connection error",
      evidenceCatalog: [
        {
          id: "LOG-1",
          sourceType: "log_event",
          sourceId: "L1",
          summary: "redis unavailable cache connection error",
        },
      ],
      maxCandidates: 3,
    });

    // Zero timeout retries in DEMO_MODE: only 1 live fetch attempt was made.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(provider.name).toBe("mock");
    expect(provider.fallbackReason).toBe("Gemini timeout — fell back to mock");
    expect(warnSpy).not.toHaveBeenCalledWith(expect.stringMatching(/network error/i));

    // Subsequent stages in the same investigation reuse the mock fallback immediately.
    const verifyResult = await provider.verifyCandidate({
      incidentSummary: "redis unavailable cache connection error",
      candidate: candidatesResult.candidates[0]!,
      evidenceCatalog: [
        {
          id: "LOG-1",
          sourceType: "log_event",
          sourceId: "L1",
          summary: "redis unavailable cache connection error",
        },
      ],
    });
    const actionsResult = await provider.generateActions({
      incidentSummary: "redis unavailable cache connection error",
      finalRootCause: "redis_unavailable",
      evidenceCatalog: [],
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(verifyResult.confirmedEvidenceIds).toEqual(["LOG-1"]);
    expect(actionsResult.actions.length).toBeGreaterThan(0);
    expect(errSpy).toHaveBeenCalled();
  });
});
