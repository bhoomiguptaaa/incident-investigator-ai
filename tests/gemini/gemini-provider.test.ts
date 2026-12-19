import { describe, it, expect, vi } from "vitest";
import { createGeminiEmbeddingProvider, createGeminiLLMProvider } from "@/lib/gemini/gemini-provider";

function jsonResponse(body: unknown, ok = true, status = 200): Response {
  return {
    ok,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as Response;
}

function generateContentResponse(payload: unknown): Response {
  return jsonResponse({ candidates: [{ content: { parts: [{ text: JSON.stringify(payload) }] } }] });
}

describe("createGeminiLLMProvider", () => {
  it("generateCandidates calls the generateContent endpoint with the API key and parses the JSON response", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      generateContentResponse({
        candidates: [{ rootCause: "db_connection_pool_exhaustion", score: 0.9, supportingEvidenceIds: ["LOG-1"], contradictingEvidenceIds: [] }],
      }),
    );
    const provider = createGeminiLLMProvider({ apiKey: "test-key", fetchImpl });

    const result = await provider.generateCandidates({
      incidentSummary: "checkout failing",
      evidenceCatalog: [{ id: "LOG-1", sourceType: "log_event", sourceId: "L1", summary: "timeout" }],
      maxCandidates: 3,
    });

    expect(result.candidates[0]?.rootCause).toBe("db_connection_pool_exhaustion");
    const [url, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
    expect(url).toContain("generateContent");
    // The API key must travel via the x-goog-api-key header, never the URL
    // query string -- URLs get logged by proxies/CDNs/server access logs.
    expect(url).not.toContain("test-key");
    expect((init.headers as Record<string, string>)["x-goog-api-key"]).toBe("test-key");
    expect(String(init.body)).toContain("checkout failing");
  });

  it("throws when the API responds with a non-ok status, without leaking the response body into the error message", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse({ error: "quota exceeded", secretDetail: "internal-trace-id-12345" }, false, 429));
    const provider = createGeminiLLMProvider({ apiKey: "test-key", fetchImpl });

    await expect(
      provider.generateCandidates({ incidentSummary: "x", evidenceCatalog: [], maxCandidates: 1 }),
    ).rejects.toThrow(/429/);

    try {
      await provider.generateCandidates({ incidentSummary: "x", evidenceCatalog: [], maxCandidates: 1 });
    } catch (error) {
      expect((error as Error).message).not.toContain("internal-trace-id-12345");
    }
  });

  it("throws when the model response is not valid JSON matching the expected schema", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(generateContentResponse({ candidates: [{ rootCause: 123 }] }));
    const provider = createGeminiLLMProvider({ apiKey: "test-key", fetchImpl });

    await expect(
      provider.generateCandidates({ incidentSummary: "x", evidenceCatalog: [], maxCandidates: 1 }),
    ).rejects.toThrow();
  });

  it("verifyCandidate parses confirmedEvidenceIds", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(generateContentResponse({ confirmedEvidenceIds: ["LOG-1"] }));
    const provider = createGeminiLLMProvider({ apiKey: "test-key", fetchImpl });

    const result = await provider.verifyCandidate({
      incidentSummary: "x",
      candidate: { rootCause: "y", score: 0.5, supportingEvidenceIds: ["LOG-1"], contradictingEvidenceIds: [] },
      evidenceCatalog: [],
    });

    expect(result.confirmedEvidenceIds).toEqual(["LOG-1"]);
  });

  it("generateActions parses the actions list", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(generateContentResponse({ actions: ["inspect connections"] }));
    const provider = createGeminiLLMProvider({ apiKey: "test-key", fetchImpl });

    const result = await provider.generateActions({ incidentSummary: "x", finalRootCause: "y", evidenceCatalog: [] });
    expect(result.actions).toEqual(["inspect connections"]);
  });

  it("normalizes bare JSON arrays for generateCandidates, verifyCandidate, and generateActions", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        generateContentResponse([
          { rootCause: "cpu_spike", score: 0.92, supportingEvidenceIds: ["LOG-1"], contradictingEvidenceIds: [] },
        ]),
      )
      .mockResolvedValueOnce(generateContentResponse(["LOG-1", "METRIC-2"]))
      .mockResolvedValueOnce(generateContentResponse(["Scale service replicas", "Profile hot loop"]));

    const provider = createGeminiLLMProvider({ apiKey: "test-key", model: "gemini-3.1-flash-lite", fetchImpl });

    const candidatesResult = await provider.generateCandidates({
      incidentSummary: "cpu saturated",
      evidenceCatalog: [{ id: "LOG-1", sourceType: "log_event", sourceId: "L1", summary: "cpu high" }],
      maxCandidates: 3,
    });
    expect(candidatesResult.candidates).toEqual([
      { rootCause: "cpu_spike", score: 0.92, supportingEvidenceIds: ["LOG-1"], contradictingEvidenceIds: [] },
    ]);

    const verifyResult = await provider.verifyCandidate({
      incidentSummary: "cpu saturated",
      candidate: candidatesResult.candidates[0]!,
      evidenceCatalog: [],
    });
    expect(verifyResult.confirmedEvidenceIds).toEqual(["LOG-1", "METRIC-2"]);

    const actionsResult = await provider.generateActions({
      incidentSummary: "cpu saturated",
      finalRootCause: "cpu_spike",
      evidenceCatalog: [],
    });
    expect(actionsResult.actions).toEqual(["Scale service replicas", "Profile hot loop"]);
  });

  it("still throws when a bare JSON array contains invalid candidate items", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(generateContentResponse([{ rootCause: 123 }]));
    const provider = createGeminiLLMProvider({ apiKey: "test-key", fetchImpl });

    await expect(
      provider.generateCandidates({ incidentSummary: "x", evidenceCatalog: [], maxCandidates: 1 }),
    ).rejects.toThrow();
  });

  it("extracts usageMetadata including thinking tokens and modelVersion", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      jsonResponse({
        candidates: [
          {
            content: {
              parts: [
                {
                  text: '```json\n{"candidates":[{"rootCause":"cpu_spike","score":0.85,"supportingEvidenceIds":["LOG-1"],"contradictingEvidenceIds":[]}]}\n```',
                },
              ],
            },
          },
        ],
        usageMetadata: {
          promptTokenCount: 1200,
          candidatesTokenCount: 90,
          thoughtsTokenCount: 210,
          totalTokenCount: 1500,
        },
        modelVersion: "gemini-3.6-flash",
      }),
    );
    const provider = createGeminiLLMProvider({ apiKey: "test-key", model: "gemini-3.6-flash", fetchImpl });

    const result = await provider.generateCandidates({ incidentSummary: "cpu", evidenceCatalog: [], maxCandidates: 3 });
    expect(result.candidates[0]?.rootCause).toBe("cpu_spike");
    expect(result.usage).toEqual({
      promptTokens: 1200,
      completionTokens: 90,
      thinkingTokens: 210,
      totalTokens: 1500,
    });
    expect(result.modelVersion).toBe("gemini-3.6-flash");
  });

  it("ignores thought parts when extracting JSON from thinking-capable models", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      jsonResponse({
        candidates: [
          {
            content: {
              parts: [
                { text: "Let me think step by step...", thought: true },
                { text: '{"actions":["restart service"]}' },
              ],
            },
          },
        ],
      }),
    );
    const provider = createGeminiLLMProvider({ apiKey: "test-key", model: "gemma-4-31b-it", fetchImpl });

    const result = await provider.generateActions({ incidentSummary: "x", finalRootCause: "y", evidenceCatalog: [] });
    expect(result.actions).toEqual(["restart service"]);
  });

  it("retries transient 429 rate limits with exponential backoff and respects Retry-After hints", async () => {
    const sleepCalls: number[] = [];
    const retryEvents: Array<{ attempt: number; status?: number; delayMs: number }> = [];
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        status: 429,
        headers: new Headers({ "retry-after": "2" }),
        text: async () => "rate limited",
      } as Response)
      .mockResolvedValueOnce(
        jsonResponse({ error: { message: "Quota exceeded. Please retry in 1.5s." } }, false, 429),
      )
      .mockResolvedValueOnce(
        generateContentResponse({
          candidates: [{ rootCause: "memory_leak", score: 0.9, supportingEvidenceIds: [], contradictingEvidenceIds: [] }],
        }),
      );

    const provider = createGeminiLLMProvider({
      apiKey: "test-key",
      fetchImpl,
      retry: {
        maxRetries: 3,
        initialDelayMs: 500,
        jitterRatio: 0,
        sleepImpl: async (ms) => {
          sleepCalls.push(ms);
        },
        onRetry: (info) => retryEvents.push(info),
      },
    });

    const result = await provider.generateCandidates({ incidentSummary: "oom", evidenceCatalog: [], maxCandidates: 1 });
    expect(result.candidates[0]?.rootCause).toBe("memory_leak");
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect(sleepCalls).toEqual([2000, 1500]);
    expect(retryEvents).toHaveLength(2);
  });

  it("classifies TimeoutError/AbortError as timeout (not network error) and honors maxTimeoutRetries", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const retryReasons: string[] = [];

    const timeoutFetch = vi.fn().mockRejectedValue(new DOMException("The operation was aborted due to timeout", "TimeoutError"));

    // With maxTimeoutRetries: 0, fails on the first timeout without logging "network error".
    const fastFailProvider = createGeminiLLMProvider({
      apiKey: "test-key",
      fetchImpl: timeoutFetch as unknown as typeof fetch,
      retry: {
        maxRetries: 3,
        maxTimeoutRetries: 0,
        timeoutMs: 100,
        overallDeadlineMs: 500,
        sleepImpl: vi.fn().mockResolvedValue(undefined),
        onRetry: (info) => retryReasons.push(info.reason),
      },
    });

    await expect(
      fastFailProvider.generateCandidates({ incidentSummary: "x", evidenceCatalog: [], maxCandidates: 1 }),
    ).rejects.toThrow(/timed out after 500ms/i);
    expect(timeoutFetch).toHaveBeenCalledTimes(1);
    expect(retryReasons).toEqual([]);
    expect(warnSpy).not.toHaveBeenCalled();
    expect(errSpy).toHaveBeenCalledWith(expect.stringMatching(/timed out or aborted/i));

    // With maxTimeoutRetries: 1, logs timeout (never "network error") and stops after 1 retry.
    timeoutFetch.mockClear();
    warnSpy.mockClear();
    const oneRetryProvider = createGeminiLLMProvider({
      apiKey: "test-key",
      fetchImpl: timeoutFetch as unknown as typeof fetch,
      retry: {
        maxRetries: 3,
        maxTimeoutRetries: 1,
        initialDelayMs: 5,
        jitterRatio: 0,
        timeoutMs: 100,
        overallDeadlineMs: 500,
        sleepImpl: vi.fn().mockResolvedValue(undefined),
        onRetry: (info) => retryReasons.push(info.reason),
      },
    });

    await expect(
      oneRetryProvider.generateCandidates({ incidentSummary: "x", evidenceCatalog: [], maxCandidates: 1 }),
    ).rejects.toThrow(/timed out after 500ms/i);
    expect(timeoutFetch).toHaveBeenCalledTimes(2);
    expect(retryReasons).toEqual(["timeout"]);
    expect(warnSpy).toHaveBeenCalledWith(expect.stringMatching(/timed out; retrying/i));
    expect(warnSpy).not.toHaveBeenCalledWith(expect.stringMatching(/network error/i));

    warnSpy.mockRestore();
    errSpy.mockRestore();
  });

  it("aborts hanging requests after timeoutMs and enforces the overall deadline across retries", async () => {
    const fetchImpl = vi.fn(
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((_, reject) => {
          const signal = init?.signal;
          if (!signal) {
            reject(new Error("missing abort signal"));
            return;
          }
          if (signal.aborted) {
            reject(signal.reason ?? new Error("aborted"));
            return;
          }
          signal.addEventListener("abort", () => reject(signal.reason ?? new Error("aborted")), {
            once: true,
          });
        }),
    );
    const provider = createGeminiLLMProvider({
      apiKey: "test-key",
      fetchImpl: fetchImpl as unknown as typeof fetch,
      retry: {
        maxRetries: 5,
        timeoutMs: 10,
        overallDeadlineMs: 25,
        initialDelayMs: 5,
        maxDelayMs: 5,
        jitterRatio: 0,
        sleepImpl: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      },
    });

    const startedAt = Date.now();
    await expect(
      provider.generateCandidates({ incidentSummary: "x", evidenceCatalog: [], maxCandidates: 1 }),
    ).rejects.toThrow(/timed out after 25ms/i);
    expect(Date.now() - startedAt).toBeLessThan(500);
    expect(fetchImpl).toHaveBeenCalled();
    const [, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
    expect(init.signal).toBeTruthy();
  });

  it("fails fast without retrying when free-tier quota limit is permanently 0", async () => {
    const sleepImpl = vi.fn().mockResolvedValue(undefined);
    const fetchImpl = vi.fn().mockResolvedValue(
      jsonResponse(
        { error: { message: "Quota exceeded for metric: generate_content_free_tier_requests, limit: 0. Please retry in 12h." } },
        false,
        429,
      ),
    );

    const provider = createGeminiLLMProvider({
      apiKey: "test-key",
      fetchImpl,
      retry: { maxRetries: 5, initialDelayMs: 1000, sleepImpl },
    });

    await expect(
      provider.generateCandidates({ incidentSummary: "x", evidenceCatalog: [], maxCandidates: 1 }),
    ).rejects.toThrow(/429/);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(sleepImpl).not.toHaveBeenCalled();
  });
});

describe("createGeminiEmbeddingProvider", () => {
  it("calls batchEmbedContents, requests 768 dimensions, and returns one L2-normalized vector per input", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      jsonResponse({ embeddings: [{ values: [0.1, 0.2] }, { values: [0.3, 0.4] }] }),
    );
    const provider = createGeminiEmbeddingProvider({ apiKey: "test-key", fetchImpl });

    const vectors = await provider.embed(["a", "b"]);

    // vector(768) in supabase/migrations/0001_init.sql -- if this ever
    // silently reverted to the API's 3072-dim default, a real deployment's
    // first upsertDocument call would fail with a pgvector dimension
    // mismatch.
    const [url, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
    const requestBody = JSON.parse(String(init.body)) as { requests: Array<{ outputDimensionality: number }> };
    expect(requestBody.requests.every((r) => r.outputDimensionality === 768)).toBe(true);

    // Each returned vector is unit length regardless of the raw magnitude
    // the API happened to return.
    for (const vector of vectors) {
      const magnitude = Math.sqrt(vector.reduce((sum, v) => sum + v * v, 0));
      expect(magnitude).toBeCloseTo(1, 10);
    }

    expect(url).toContain("batchEmbedContents");
    expect(url).not.toContain("test-key");
    expect((init.headers as Record<string, string>)["x-goog-api-key"]).toBe("test-key");
  });

  it("throws when the embedding count does not match the input count", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse({ embeddings: [{ values: [0.1] }] }));
    const provider = createGeminiEmbeddingProvider({ apiKey: "test-key", fetchImpl });

    await expect(provider.embed(["a", "b"])).rejects.toThrow(/2 inputs/);
  });

  it("throws a status-only error without leaking response body text, on a non-ok response", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse({ error: "internal-trace-id-99999" }, false, 500));
    const provider = createGeminiEmbeddingProvider({ apiKey: "test-key", fetchImpl });

    await expect(provider.embed(["a"])).rejects.toThrow(/500/);
    try {
      await provider.embed(["a"]);
    } catch (error) {
      expect((error as Error).message).not.toContain("internal-trace-id-99999");
    }
  });
});
