import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, vi } from "vitest";
import { createMockEmbeddingProvider, createMockLLMProvider } from "@/lib/gemini/mock-provider";
import type { LLMProvider } from "@/lib/gemini/types";
import {
  CHECKPOINT_PATH,
  createEvalCheckpointManager,
  loadManifests,
  loadEmbeddedDocuments,
  parseEvaluateCliArgs,
  resolveBenchmarkModels,
  runModelArm,
} from "../../scripts/evaluate";

describe("evaluate script loaders", () => {
  it("loads at least 56 incident manifests with events and a ground-truth manifest", () => {
    const manifests = loadManifests();
    expect(manifests.length).toBeGreaterThanOrEqual(56);

    const first = manifests[0]!;
    expect(first.incident.id).toMatch(/^INC-/);
    expect(first.logEvents.length).toBeGreaterThan(0);
    expect(first.metricEvents.length).toBeGreaterThan(0);
    expect(first.manifest.expectedEvidence.length).toBeGreaterThan(0);
  });

  it("loads runbook documents with real (non-null) mock embeddings attached", async () => {
    const documents = await loadEmbeddedDocuments();
    expect(documents.length).toBe(11);
    for (const doc of documents) {
      expect(doc.embedding).not.toBeNull();
      expect(doc.embedding!.length).toBeGreaterThan(0);
    }
  });

  it("resolves at least two Gemini benchmark models by default and honors EVAL_GEMINI_MODELS", () => {
    expect(resolveBenchmarkModels("gemini-3.6-flash")).toEqual(["gemini-2.5-flash", "gemini-3.1-flash-lite"]);
    expect(resolveBenchmarkModels("gemini-2.5-flash")).toEqual(["gemini-2.5-flash", "gemini-3.1-flash-lite"]);
    expect(resolveBenchmarkModels()).toEqual(["gemini-2.5-flash", "gemini-3.1-flash-lite"]);
    expect(resolveBenchmarkModels("gemini-3.6-flash", "gemini-2.5-flash, gemini-3.1-flash-lite, gemma-4-26b-a4b-it")).toEqual([
      "gemini-2.5-flash",
      "gemini-3.1-flash-lite",
      "gemma-4-26b-a4b-it",
    ]);
  });

  it("parses --fresh CLI flag and points CHECKPOINT_PATH to data/.eval-checkpoint.json", () => {
    expect(parseEvaluateCliArgs([])).toEqual({
      fresh: false,
      dataset: "synthetic",
      datasetDir: "data/external",
      ablation: null,
    });
    expect(parseEvaluateCliArgs(["--fresh"])).toEqual({
      fresh: true,
      dataset: "synthetic",
      datasetDir: "data/external",
      ablation: null,
    });
    expect(parseEvaluateCliArgs(["--dataset", "external", "--dataset-dir", "data/external/sample", "--ablation", "topology"])).toEqual({
      fresh: false,
      dataset: "external",
      datasetDir: "data/external/sample",
      ablation: "topology",
    });
    expect(parseEvaluateCliArgs(["--dataset=external", "--dataset-dir=data/x"])).toEqual({
      fresh: false,
      dataset: "external",
      datasetDir: "data/x",
      ablation: null,
    });
    expect(() => parseEvaluateCliArgs(["--dataset", "bogus"])).toThrow(/Invalid value for --dataset/);
    expect(() => parseEvaluateCliArgs(["--ablation", "bogus"])).toThrow(/Invalid value for --ablation/);
    expect(CHECKPOINT_PATH.endsWith(path.join("data", ".eval-checkpoint.json"))).toBe(true);
  });

  it("saves completed cases incrementally, resumes skipping cached cases, retries failures, and clears on --fresh", async () => {
    const tempDir = mkdtempSync(path.join(os.tmpdir(), "eval-checkpoint-test-"));
    const checkpointPath = path.join(tempDir, "data", ".eval-checkpoint.json");

    try {
      const manifests = loadManifests().slice(0, 2);
      const firstId = manifests[0]!.incident.id;
      const secondId = manifests[1]!.incident.id;
      const embeddingProvider = createMockEmbeddingProvider();
      const baseMock = createMockLLMProvider();

      // Run #1: first incident succeeds (saved incrementally), second fails (excluded from checkpoint).
      let retries = 0;
      let retryWaitMs = 0;
      let failSecond = true;
      const generateCandidatesSpy1 = vi.fn(async (input: Parameters<LLMProvider["generateCandidates"]>[0]) => {
        if (failSecond && input.incidentSummary.includes(secondId)) {
          throw new Error("simulated transient failure");
        }
        retries += 2;
        retryWaitMs += 4500;
        return baseMock.generateCandidates(input);
      });
      const provider1: LLMProvider = {
        name: "gemini",
        model: "gemini-3.1-flash-lite",
        generateCandidates: generateCandidatesSpy1,
        verifyCandidate: baseMock.verifyCandidate,
        generateActions: baseMock.generateActions,
      };

      const checkpoint1 = createEvalCheckpointManager(checkpointPath);
      const run1 = await runModelArm({
        testManifests: manifests,
        documents: [],
        allIncidentSummaries: () => [],
        llmProvider: provider1,
        embeddingProvider,
        modelId: "gemini-3.1-flash-lite",
        ablationName: "primary",
        interRequestDelayMs: 0,
        checkpoint: checkpoint1,
        getRetryStats: () => ({ retries, retryWaitMs }),
      });

      expect(run1.cases[0]?.failed).toBe(false);
      expect(run1.cases[1]?.failed).toBe(true);
      expect(run1.rateLimitRetries).toBe(2);
      expect(existsSync(checkpointPath)).toBe(true);

      const saved = JSON.parse(readFileSync(checkpointPath, "utf8")) as {
        entries: Record<string, Record<string, Record<string, unknown>>>;
      };
      expect(saved.entries["gemini-3.1-flash-lite"]?.["primary"]?.[firstId]).toBeDefined();
      expect(saved.entries["gemini-3.1-flash-lite"]?.["primary"]?.[secondId]).toBeUndefined();

      // Run #2 (resume): reload checkpoint from disk; first case is skipped, second is retried and succeeds.
      failSecond = false;
      const generateCandidatesSpy2 = vi.fn(baseMock.generateCandidates);
      const provider2: LLMProvider = {
        name: "gemini",
        model: "gemini-3.1-flash-lite",
        generateCandidates: generateCandidatesSpy2,
        verifyCandidate: baseMock.verifyCandidate,
        generateActions: baseMock.generateActions,
      };

      retries = 0;
      retryWaitMs = 0;
      const checkpoint2 = createEvalCheckpointManager(checkpointPath);
      const run2 = await runModelArm({
        testManifests: manifests,
        documents: [],
        allIncidentSummaries: () => [],
        llmProvider: provider2,
        embeddingProvider,
        modelId: "gemini-3.1-flash-lite",
        ablationName: "primary",
        interRequestDelayMs: 0,
        checkpoint: checkpoint2,
        getRetryStats: () => ({ retries, retryWaitMs }),
      });

      expect(generateCandidatesSpy2).toHaveBeenCalledTimes(1);
      expect(generateCandidatesSpy2.mock.calls[0]![0].incidentSummary).toContain(secondId);
      expect(run2.cases.every((c) => !c.failed)).toBe(true);
      expect(run2.rateLimitRetries).toBe(2);
      expect(run2.totalRetryWaitMs).toBe(4500);

      // Separate ablation key does not collide with "primary" for the same model.
      const generateCandidatesSpyAblation = vi.fn(baseMock.generateCandidates);
      const provider3: LLMProvider = { ...provider2, generateCandidates: generateCandidatesSpyAblation };
      await runModelArm({
        testManifests: manifests.slice(0, 1),
        documents: [],
        allIncidentSummaries: () => [],
        llmProvider: provider3,
        embeddingProvider,
        modelId: "gemini-3.1-flash-lite",
        ablationName: "ablation_a_without_retrieval",
        interRequestDelayMs: 0,
        checkpoint: checkpoint2,
      });
      expect(generateCandidatesSpyAblation).toHaveBeenCalledTimes(1);

      // Run #3 (--fresh): clears existing checkpoint and re-runs all cases.
      const generateCandidatesSpyFresh = vi.fn(baseMock.generateCandidates);
      const providerFresh: LLMProvider = { ...provider2, generateCandidates: generateCandidatesSpyFresh };
      const freshCheckpoint = createEvalCheckpointManager(checkpointPath, { fresh: true });
      await runModelArm({
        testManifests: manifests,
        documents: [],
        allIncidentSummaries: () => [],
        llmProvider: providerFresh,
        embeddingProvider,
        modelId: "gemini-3.1-flash-lite",
        ablationName: "primary",
        interRequestDelayMs: 0,
        checkpoint: freshCheckpoint,
      });
      expect(generateCandidatesSpyFresh).toHaveBeenCalledTimes(2);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
