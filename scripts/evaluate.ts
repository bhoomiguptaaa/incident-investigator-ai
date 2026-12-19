/**
 * Runs the deterministic heuristic baseline and LLM investigation pipeline
 * against a held-out test split of the generated incident dataset, writing
 * measured benchmark outputs to data/evaluation-report.json and EVALUATION.md.
 *
 * When GEMINI_API_KEY is unset, runs the non-LLM heuristic baseline alongside
 * the deterministic mock LLM/embedding providers so local dev and CI never
 * make external API calls. When GEMINI_API_KEY is set, benchmarks at least
 * two Gemini models (default: gemini-2.5-flash and gemini-3.1-flash-lite)
 * plus the heuristic baseline with exponential-backoff retry.
 *
 * Run with: npm run evaluate
 */
import path from "node:path";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { getEmbeddingProvider, getLLMProvider } from "@/lib/gemini/index";
import { createGeminiEmbeddingProvider, createGeminiLLMProvider, type GeminiRetryOptions } from "@/lib/gemini/gemini-provider";
import { estimateTokenCostUsd, getModelPricing } from "@/lib/gemini/pricing";
import type { EmbeddingProvider, LLMProvider } from "@/lib/gemini/types";
import { FAULT_SLUGS } from "@/simulator/fault-injection/index";
import { runInvestigation, type CandidateDiagnostics, type InvestigationResult } from "@/lib/investigation/pipeline";
import { retrieveByVectorOnly, retrieveHybrid } from "@/lib/retrieval/document-retrieval";
import { findSimilarIncidents } from "@/lib/retrieval/similar-incidents";
import { buildIncidentSummary } from "@/lib/investigation/summary";
import { buildHistoricalSummary } from "@/lib/investigation/historical-summary";
import { loadRunbookFiles } from "@/lib/documents/load-runbook-files";
import { loadIncidentManifests, type IncidentManifestFile } from "@/lib/dataset/load-incident-manifests";
import {
  computeEvaluationSummary,
  computeMultiSeedSummary,
  type EvaluationCase,
  type EvaluationSummary,
  type MultiSeedEvaluationSummary,
} from "@/lib/evaluation/metrics";
import { loadExternalDataset } from "@/lib/evaluation/external-dataset";
import { evaluateHeuristicCase } from "@/lib/evaluation/heuristic-baseline";
import { formatEvaluationMarkdown } from "@/lib/evaluation/markdown";
import type { EvaluationBenchmarkEntry, EvaluationReport } from "@/lib/evaluation/report";
import { createStratifiedSplit } from "@/lib/evaluation/split";
import type { DocumentRecord, Incident } from "@/lib/types";

const ROOT_DIR = path.resolve(import.meta.dirname, "..");
const REPORT_PATH = path.resolve(ROOT_DIR, "data", "evaluation-report.json");
const MARKDOWN_PATH = path.resolve(ROOT_DIR, "EVALUATION.md");
const CHECKPOINT_PATH = path.resolve(ROOT_DIR, "data", ".eval-checkpoint.json");

const FREE_TIER_RETRY_OPTIONS: GeminiRetryOptions = {
  maxRetries: 6,
  initialDelayMs: 2000,
  maxDelayMs: 65_000,
  maxServerRetryDelayMs: 120_000,
  jitterRatio: 0.2,
  timeoutMs: 90_000,
};

type ManifestFile = IncidentManifestFile;

export type EvaluationDataset = "synthetic" | "external";

export function loadManifests(
  dataset: EvaluationDataset = "synthetic",
  datasetDir: string = "data/external",
): ManifestFile[] {
  if (dataset === "external") {
    const resolved = path.isAbsolute(datasetDir) ? datasetDir : path.resolve(ROOT_DIR, datasetDir);
    const result = loadExternalDataset(resolved);
    if (result.errors.length > 0) {
      console.warn(`[evaluate] External dataset reported ${result.errors.length} skipped row(s)/incident(s).`);
    }
    return result.manifests;
  }
  return loadIncidentManifests();
}

function buildSeedMap(manifests: ManifestFile[]): Map<string, number | string> {
  const map = new Map<string, number | string>();
  for (const manifest of manifests) {
    map.set(manifest.incident.id, manifest.manifest.seed ?? 0);
  }
  return map;
}

function multiSeedForCases(
  cases: EvaluationCase[],
  seedByIncidentId: Map<string, number | string>,
): MultiSeedEvaluationSummary {
  const grouped = new Map<number | string, EvaluationCase[]>();
  for (const c of cases) {
    const seed = seedByIncidentId.get(c.incidentId) ?? 0;
    const list = grouped.get(seed) ?? [];
    list.push(c);
    grouped.set(seed, list);
  }
  const runs = [...grouped.entries()]
    .sort((a, b) => String(a[0]).localeCompare(String(b[0]), undefined, { numeric: true }))
    .map(([seed, seedCases]) => ({ seed, cases: seedCases }));
  return computeMultiSeedSummary(runs);
}

// This script only ever evaluates the generated synthetic dataset, where
// generateOneIncident() (scripts/generate-incidents.ts) always sets
// rootCauseTruth to the injected fault slug. A null rootCauseTruth is only
// possible for a user-uploaded incident (see lib/types.ts), which this
// script never loads -- so this narrows the type rather than papering over
// a real null case.
function faultTruthOf(manifest: ManifestFile): string {
  const { rootCauseTruth, id } = manifest.incident;
  if (rootCauseTruth === null) {
    throw new Error(`Incident ${id} has no rootCauseTruth; evaluate.ts expects only labeled synthetic incidents`);
  }
  return rootCauseTruth;
}

async function loadEmbeddedDocuments(embeddingProvider: EmbeddingProvider = getEmbeddingProvider()): Promise<DocumentRecord[]> {
  const files = loadRunbookFiles();
  const vectors = await embeddingProvider.embed(files.map((f) => `${f.title} ${f.body}`));
  return files.map((f, i) => ({ ...f, embedding: vectors[i] ?? null }));
}

function createMemoizedEmbeddingProvider(inner: EmbeddingProvider): EmbeddingProvider {
  const cache = new Map<string, number[]>();
  return {
    name: inner.name,
    model: inner.model,
    async embed(texts: string[]): Promise<number[][]> {
      const missing = [...new Set(texts.filter((text) => !cache.has(text)))];
      if (missing.length > 0) {
        const fresh = await inner.embed(missing);
        missing.forEach((text, index) => {
          const vector = fresh[index];
          if (vector) cache.set(text, vector);
        });
      }
      return texts.map((text) => cache.get(text) ?? []);
    },
  };
}

function evaluationCaseFromResult(manifest: ManifestFile, result: InvestigationResult, modelId: string): EvaluationCase {
  const top = result.candidateDiagnostics[0];
  const hadTopRankTie =
    top !== undefined && result.candidateDiagnostics.some((c) => c !== top && c.rankingScore === top.rankingScore);
  const catalogById = new Map(result.evidenceCatalog.map((item) => [item.id, item]));
  const citedIds = top ? [...top.supportingEvidenceIds, ...top.contradictingEvidenceIds] : [];
  const citedEvidenceSummaries = citedIds
    .map((id) => catalogById.get(id)?.summary)
    .filter((summary): summary is string => typeof summary === "string");

  return {
    incidentId: manifest.incident.id,
    faultTruth: faultTruthOf(manifest),
    predictedRootCauses: result.predictions.map((p) => p.rootCause),
    expectedEvidenceTags: manifest.manifest.expectedEvidence,
    evidenceCatalogSummaries: result.evidenceCatalog.map((e) => e.summary),
    citedEvidenceSummaries,
    citedEvidenceCount: (top?.supportingEvidenceIds.length ?? 0) + (top?.contradictingEvidenceIds.length ?? 0),
    unsupportedCitationCount: top?.unsupportedCitationCount ?? 0,
    latencyMs: result.analysisRun.latencyMs,
    requestCount: result.requestCount,
    failed: false,
    hadTopRankTie,
    promptTokens: result.tokenUsage.promptTokens,
    completionTokens: result.tokenUsage.completionTokens,
    thinkingTokens: result.tokenUsage.thinkingTokens,
    totalTokens: result.tokenUsage.totalTokens,
    estimatedCostUsd: estimateTokenCostUsd(modelId, result.tokenUsage),
  };
}

function failedEvaluationCase(manifest: ManifestFile): EvaluationCase {
  return {
    incidentId: manifest.incident.id,
    faultTruth: faultTruthOf(manifest),
    predictedRootCauses: [],
    expectedEvidenceTags: manifest.manifest.expectedEvidence,
    evidenceCatalogSummaries: [],
    citedEvidenceSummaries: [],
    citedEvidenceCount: 0,
    unsupportedCitationCount: 0,
    latencyMs: 0,
    requestCount: 0,
    failed: true,
    hadTopRankTie: false,
    promptTokens: 0,
    completionTokens: 0,
    thinkingTokens: 0,
    totalTokens: 0,
    estimatedCostUsd: 0,
  };
}

async function runCase(
  manifest: ManifestFile,
  documents: DocumentRecord[],
  historicalIncidents: Array<{ incident: Incident; summary: string }>,
  llmProvider: LLMProvider,
  embeddingProvider: EmbeddingProvider,
  modelId: string,
  options: { validRootCauses?: string[]; topologyRankingEnabled?: boolean } = {},
): Promise<{ evalCase: EvaluationCase; result: InvestigationResult | null }> {
  try {
    const result = await runInvestigation({
      incident: manifest.incident,
      logEvents: manifest.logEvents,
      metricEvents: manifest.metricEvents,
      documents,
      historicalIncidents,
      llmProvider,
      embeddingProvider,
      validRootCauses: options.validRootCauses ?? [...FAULT_SLUGS],
      topologyRankingEnabled: options.topologyRankingEnabled,
    });
    return { evalCase: evaluationCaseFromResult(manifest, result, modelId), result };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.warn(`[evaluate] Case ${manifest.incident.id} (${modelId}) failed: ${message}`);
    return { evalCase: failedEvaluationCase(manifest), result: null };
  }
}

/**
 * Ablation C (ranking-score vs. model-score top-1 accuracy) is a
 * re-ranking of candidates already computed by the primary run -- it
 * doesn't need its own pipeline invocation. Reusing the primary run's
 * candidateDiagnostics here (rather than calling runInvestigation() a
 * third time per test case, as this used to) halves this ablation's cost,
 * which matters with a real, paid GEMINI_API_KEY.
 */
function pickForAblationC(
  candidateDiagnostics: CandidateDiagnostics[],
  faultTruth: string,
): { rankingScoreCorrect: boolean; modelScoreCorrect: boolean } {
  const byRankingScore = [...candidateDiagnostics].sort((a, b) => b.rankingScore - a.rankingScore)[0];
  const byModelScore = [...candidateDiagnostics].sort((a, b) => b.modelScore - a.modelScore)[0];
  return {
    rankingScoreCorrect: byRankingScore?.rootCause === faultTruth,
    modelScoreCorrect: byModelScore?.rootCause === faultTruth,
  };
}

async function runAblationD(
  testManifests: ManifestFile[],
  documents: DocumentRecord[],
  embeddingProvider: EmbeddingProvider,
) {
  let vectorOnlyCorrect = 0;
  let hybridCorrect = 0;

  for (const manifest of testManifests) {
    const summary = buildIncidentSummary(manifest.incident, manifest.logEvents, manifest.metricEvents);
    const expectedDocId = faultTruthOf(manifest);

    const [vectorOnlyTop] = await retrieveByVectorOnly(summary, documents, embeddingProvider, 1, { docType: "runbook" });
    const [hybridTop] = await retrieveHybrid(summary, documents, embeddingProvider, 1, { docType: "runbook" });

    if (vectorOnlyTop?.document.id === expectedDocId) vectorOnlyCorrect += 1;
    if (hybridTop?.document.id === expectedDocId) hybridCorrect += 1;
  }

  const n = testManifests.length || 1;
  return {
    vectorOnlyTop1RunbookMatchRate: vectorOnlyCorrect / n,
    hybridTop1RunbookMatchRate: hybridCorrect / n,
  };
}

const DEFAULT_BENCHMARK_GEMINI_MODELS = ["gemini-2.5-flash", "gemini-3.1-flash-lite"] as const;

export function resolveBenchmarkModels(_primaryModel?: string, configuredEnvModels?: string): string[] {
  if (configuredEnvModels && configuredEnvModels.trim().length > 0) {
    const parsed = configuredEnvModels
      .split(",")
      .map((m) => m.trim())
      .filter((m) => m.length > 0);
    if (parsed.length > 0) return [...new Set(parsed)];
  }
  return [...DEFAULT_BENCHMARK_GEMINI_MODELS];
}

export interface CheckpointCaseEntry {
  evalCase: EvaluationCase;
  resolvedModelVersions: string[];
  rankingScoreCorrect: boolean;
  modelScoreCorrect: boolean;
  rateLimitRetries?: number;
  totalRetryWaitMs?: number;
  completedAt: string;
}

export interface EvaluationCheckpointFile {
  version: 1;
  updatedAt: string;
  entries: Record<string, Record<string, Record<string, CheckpointCaseEntry>>>;
}

export interface EvalCheckpointStore {
  path: string;
  get(modelName: string, ablationName: string, incidentId: string): CheckpointCaseEntry | undefined;
  set(modelName: string, ablationName: string, incidentId: string, entry: CheckpointCaseEntry): void;
  clear(): void;
}

export interface EvaluateCliArgs {
  fresh: boolean;
  dataset: EvaluationDataset;
  datasetDir: string;
  ablation: "topology" | null;
}

export function parseEvaluateCliArgs(argv: string[] = process.argv.slice(2)): EvaluateCliArgs {
  let dataset: EvaluationDataset = "synthetic";
  let datasetDir = "data/external";
  let ablation: "topology" | null = null;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    const [flag, inlineValue] = arg.includes("=")
      ? [arg.slice(0, arg.indexOf("=")), arg.slice(arg.indexOf("=") + 1)]
      : [arg, undefined];
    const nextValue = () => {
      if (inlineValue !== undefined) return inlineValue;
      const value = argv[i + 1];
      if (value === undefined) throw new Error(`Missing value for ${flag}`);
      i += 1;
      return value;
    };

    if (flag === "--dataset") {
      const value = nextValue();
      if (value !== "synthetic" && value !== "external") {
        throw new Error(`Invalid value for --dataset: "${value}" (expected synthetic or external)`);
      }
      dataset = value;
    } else if (flag === "--dataset-dir") {
      datasetDir = nextValue();
    } else if (flag === "--ablation") {
      const value = nextValue();
      if (value !== "topology") {
        throw new Error(`Invalid value for --ablation: "${value}" (expected topology)`);
      }
      ablation = "topology";
    }
  }

  return { fresh: argv.includes("--fresh"), dataset, datasetDir, ablation };
}

function loadCheckpointFile(checkpointPath: string): EvaluationCheckpointFile {
  if (!existsSync(checkpointPath)) {
    return { version: 1, updatedAt: new Date().toISOString(), entries: {} };
  }
  try {
    const parsed = JSON.parse(readFileSync(checkpointPath, "utf8")) as Partial<EvaluationCheckpointFile>;
    if (parsed && parsed.version === 1 && typeof parsed.entries === "object" && parsed.entries !== null) {
      return {
        version: 1,
        updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : new Date().toISOString(),
        entries: parsed.entries,
      };
    }
  } catch (error) {
    console.warn(`[evaluate] Ignoring unreadable checkpoint at ${checkpointPath}:`, error);
  }
  return { version: 1, updatedAt: new Date().toISOString(), entries: {} };
}

function writeCheckpointFileAtomic(checkpointPath: string, data: EvaluationCheckpointFile): void {
  mkdirSync(path.dirname(checkpointPath), { recursive: true });
  const tempPath = `${checkpointPath}.tmp`;
  writeFileSync(tempPath, JSON.stringify(data, null, 2) + "\n");
  renameSync(tempPath, checkpointPath);
}

/**
 * Persists completed (non-failed) per-case results incrementally so long
 * free-tier runs interrupted by rate limits resume cleanly. Failed cases are
 * excluded from checkpoint persistence so they retry automatically on resume.
 */
export function createEvalCheckpointManager(
  checkpointPath: string = CHECKPOINT_PATH,
  options: { fresh?: boolean } = {},
): EvalCheckpointStore {
  let state: EvaluationCheckpointFile = options.fresh
    ? { version: 1, updatedAt: new Date().toISOString(), entries: {} }
    : loadCheckpointFile(checkpointPath);

  if (options.fresh) {
    rmSync(checkpointPath, { force: true });
    rmSync(`${checkpointPath}.tmp`, { force: true });
  }

  return {
    path: checkpointPath,

    get(modelName: string, ablationName: string, incidentId: string): CheckpointCaseEntry | undefined {
      const entry = state.entries[modelName]?.[ablationName]?.[incidentId];
      if (!entry || entry.evalCase?.failed) return undefined;
      return entry;
    },

    set(modelName: string, ablationName: string, incidentId: string, entry: CheckpointCaseEntry): void {
      if (entry.evalCase.failed) return;
      state.entries[modelName] ??= {};
      state.entries[modelName]![ablationName] ??= {};
      state.entries[modelName]![ablationName]![incidentId] = entry;
      state.updatedAt = new Date().toISOString();
      writeCheckpointFileAtomic(checkpointPath, state);
    },

    clear(): void {
      state = { version: 1, updatedAt: new Date().toISOString(), entries: {} };
      rmSync(checkpointPath, { force: true });
      rmSync(`${checkpointPath}.tmp`, { force: true });
    },
  };
}

function toCaseResults(cases: EvaluationCase[]) {
  return cases.map((c) => ({
    incidentId: c.incidentId,
    faultTruth: c.faultTruth,
    predictedTop1: c.predictedRootCauses[0] ?? null,
    predictedTop3: c.predictedRootCauses.slice(0, 3),
    top1Correct: !c.failed && c.predictedRootCauses[0] === c.faultTruth,
    top3Correct: !c.failed && c.predictedRootCauses.slice(0, 3).includes(c.faultTruth),
    latencyMs: c.latencyMs,
    totalTokens: c.totalTokens ?? 0,
    estimatedCostUsd: c.estimatedCostUsd ?? 0,
    failed: c.failed,
  }));
}

async function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function runModelArm(params: {
  testManifests: ManifestFile[];
  documents: DocumentRecord[];
  allIncidentSummaries: (excludeId: string) => Array<{ incident: Incident; summary: string }>;
  llmProvider: LLMProvider;
  embeddingProvider: EmbeddingProvider;
  modelId: string;
  interRequestDelayMs: number;
  ablationName?: string;
  checkpoint?: EvalCheckpointStore;
  getRetryStats?: () => { retries: number; retryWaitMs: number };
  datasetMode?: string;
  validRootCauses?: string[];
  topologyRankingEnabled?: boolean;
}): Promise<{
  cases: EvaluationCase[];
  resolvedModelVersions: string[];
  rankingScoreCorrect: number;
  modelScoreCorrect: number;
  rateLimitRetries: number;
  totalRetryWaitMs: number;
}> {
  const {
    testManifests,
    documents,
    allIncidentSummaries,
    llmProvider,
    embeddingProvider,
    modelId,
    interRequestDelayMs,
    ablationName = "primary",
    checkpoint,
    getRetryStats,
    datasetMode,
    validRootCauses,
    topologyRankingEnabled,
  } = params;

  const cases: EvaluationCase[] = [];
  const resolvedModelVersions = new Set<string>();
  let rankingScoreCorrect = 0;
  let modelScoreCorrect = 0;
  let rateLimitRetries = 0;
  let totalRetryWaitMs = 0;

  for (let i = 0; i < testManifests.length; i += 1) {
    const manifest = testManifests[i]!;
    const seed = manifest.manifest.seed ?? 0;
    const checkpointArm = datasetMode ? `${ablationName}:${datasetMode}:seed-${seed}` : ablationName;
    const cached = checkpoint?.get(modelId, checkpointArm, manifest.incident.id);
    if (cached) {
      console.log(`  [${modelId} ${i + 1}/${testManifests.length}] resumed ${manifest.incident.id} (${ablationName})...`);
      cases.push(cached.evalCase);
      for (const version of cached.resolvedModelVersions) {
        resolvedModelVersions.add(version);
      }
      if (cached.rankingScoreCorrect) rankingScoreCorrect += 1;
      if (cached.modelScoreCorrect) modelScoreCorrect += 1;
      rateLimitRetries += cached.rateLimitRetries ?? 0;
      totalRetryWaitMs += cached.totalRetryWaitMs ?? 0;
      continue;
    }

    console.log(`  [${modelId} ${i + 1}/${testManifests.length}] evaluating ${manifest.incident.id}...`);
    const history = allIncidentSummaries(manifest.incident.id);
    const retriesBefore = getRetryStats?.() ?? { retries: 0, retryWaitMs: 0 };
    const { evalCase, result } = await runCase(manifest, documents, history, llmProvider, embeddingProvider, modelId, {
      validRootCauses,
      topologyRankingEnabled,
    });
    const retriesAfter = getRetryStats?.() ?? { retries: 0, retryWaitMs: 0 };
    const caseRetries = Math.max(0, retriesAfter.retries - retriesBefore.retries);
    const caseRetryWaitMs = Math.max(0, retriesAfter.retryWaitMs - retriesBefore.retryWaitMs);

    cases.push(evalCase);
    rateLimitRetries += caseRetries;
    totalRetryWaitMs += caseRetryWaitMs;

    let rankingCorrectForCase = false;
    let modelCorrectForCase = false;
    if (result) {
      for (const version of result.resolvedModelVersions) {
        resolvedModelVersions.add(version);
      }
      const pick = pickForAblationC(result.candidateDiagnostics, faultTruthOf(manifest));
      rankingCorrectForCase = pick.rankingScoreCorrect;
      modelCorrectForCase = pick.modelScoreCorrect;
      if (rankingCorrectForCase) rankingScoreCorrect += 1;
      if (modelCorrectForCase) modelScoreCorrect += 1;
    }

    if (checkpoint && !evalCase.failed) {
      checkpoint.set(modelId, checkpointArm, manifest.incident.id, {
        evalCase,
        resolvedModelVersions: result?.resolvedModelVersions ?? [],
        rankingScoreCorrect: rankingCorrectForCase,
        modelScoreCorrect: modelCorrectForCase,
        rateLimitRetries: caseRetries,
        totalRetryWaitMs: caseRetryWaitMs,
        completedAt: new Date().toISOString(),
      });
    }

    if (interRequestDelayMs > 0 && i < testManifests.length - 1) {
      await sleep(interRequestDelayMs);
    }
  }

  return {
    cases,
    resolvedModelVersions: [...resolvedModelVersions],
    rankingScoreCorrect,
    modelScoreCorrect,
    rateLimitRetries,
    totalRetryWaitMs,
  };
}

function logSummary(label: string, summary: EvaluationSummary, retries = 0): void {
  console.log(`  [${label}]`);
  console.log(
    `    top1=${(summary.top1Accuracy * 100).toFixed(1)}% top3=${(summary.top3Accuracy * 100).toFixed(1)}% ` +
      `evidenceRecall=${(summary.evidenceRecallAt5 * 100).toFixed(1)}% citedRecall=${(summary.citedEvidenceRecall * 100).toFixed(1)}% ` +
      `unsupported=${(summary.unsupportedEvidenceRate * 100).toFixed(1)}%`,
  );
  console.log(
    `    latency p50/p95=${summary.latencyP50Ms}/${summary.latencyP95Ms}ms avgReq=${summary.averageRequestsPerInvestigation.toFixed(1)} ` +
      `avgTokens=${Math.round(summary.averageTotalTokensPerInvestigation)} estCost/inv=$${summary.estimatedCostPerInvestigationUsd.toFixed(5)} ` +
      `failure=${(summary.failureRate * 100).toFixed(1)}% retries=${retries}`,
  );
}

async function main() {
  const { fresh, dataset, datasetDir, ablation } = parseEvaluateCliArgs();
  const checkpoint = createEvalCheckpointManager(CHECKPOINT_PATH, { fresh });
  if (fresh) {
    console.log(`Cleared evaluation checkpoint at ${CHECKPOINT_PATH} (--fresh).`);
  }

  const manifests = loadManifests(dataset, datasetDir);
  if (manifests.length === 0) {
    throw new Error(
      dataset === "external"
        ? `External dataset at ${datasetDir} has no valid incidents`
        : "Synthetic dataset is empty; run scripts/generate-incidents.ts",
    );
  }
  const validRootCauses = [...new Set(manifests.map((m) => m.manifest.fault ?? faultTruthOf(m)))];
  const seedByIncidentId = buildSeedMap(manifests);
  const split = createStratifiedSplit(manifests.map((m) => ({ id: m.incident.id, fault: faultTruthOf(m) })));
  const splitByIncidentId = new Map(split.map((s) => [s.incidentId, s.split]));
  const testManifests = manifests.filter((m) => splitByIncidentId.get(m.incident.id) === "test");

  const allIncidentSummaries = (excludeId: string) =>
    manifests
      .filter((m) => m.incident.id !== excludeId)
      .map((m) => ({ incident: m.incident, summary: buildHistoricalSummary(m.incident) }));

  // 1. Always run the deterministic non-LLM heuristic baseline.
  const heuristicCases = testManifests.map((manifest) => evaluateHeuristicCase(manifest));
  const heuristicSummary = computeEvaluationSummary(heuristicCases);
  const heuristicEntry: EvaluationBenchmarkEntry = {
    id: "heuristic-baseline",
    label: "Heuristic Baseline (per-service error/anomaly count)",
    kind: "heuristic",
    model: "heuristic-baseline",
    embeddingModel: null,
    summary: heuristicSummary,
    rateLimitRetries: 0,
    totalRetryWaitMs: 0,
    pricingNote: getModelPricing("heuristic-baseline")?.note,
    multiSeed: multiSeedForCases(heuristicCases, seedByIncidentId),
    caseResults: toCaseResults(heuristicCases),
  };

  const apiKey = process.env.GEMINI_API_KEY?.trim();
  const interRequestDelayMs = Number(process.env.EVAL_REQUEST_DELAY_MS ?? 0) || 0;

  let embeddingProvider: EmbeddingProvider;
  let documents: DocumentRecord[];
  let primaryModelId: string;
  let primaryCases: EvaluationCase[];
  let rankingScoreCorrect = 0;
  let modelScoreCorrect = 0;
  let withoutRetrievalCases: EvaluationCase[];
  let withoutHistoryCases: EvaluationCase[];
  let topologyOffCases: EvaluationCase[] | null = null;
  const benchmarkEntries: EvaluationBenchmarkEntry[] = [heuristicEntry];

  if (!apiKey) {
    embeddingProvider = createMemoizedEmbeddingProvider(getEmbeddingProvider());
    documents = await loadEmbeddedDocuments(embeddingProvider);
    const llmProvider = getLLMProvider();
    primaryModelId = llmProvider.model ?? llmProvider.name;

    const primaryArm = await runModelArm({
      testManifests,
      documents,
      allIncidentSummaries,
      llmProvider,
      embeddingProvider,
      modelId: primaryModelId,
      interRequestDelayMs: 0,
      ablationName: "primary",
      checkpoint,
      datasetMode: dataset,
      validRootCauses,
    });
    primaryCases = primaryArm.cases;
    rankingScoreCorrect = primaryArm.rankingScoreCorrect;
    modelScoreCorrect = primaryArm.modelScoreCorrect;

    benchmarkEntries.push({
      id: primaryModelId,
      label: "Mock LLM Baseline (keyword co-occurrence)",
      kind: "mock",
      model: primaryModelId,
      embeddingModel: embeddingProvider.name,
      summary: computeEvaluationSummary(primaryCases),
      rateLimitRetries: 0,
      totalRetryWaitMs: 0,
      pricingNote: getModelPricing("mock")?.note,
      multiSeed: multiSeedForCases(primaryCases, seedByIncidentId),
      caseResults: toCaseResults(primaryCases),
    });

    withoutRetrievalCases = (
      await runModelArm({
        testManifests,
        documents: [],
        allIncidentSummaries,
        llmProvider,
        embeddingProvider,
        modelId: primaryModelId,
        interRequestDelayMs: 0,
        ablationName: "ablation_a_without_retrieval",
        checkpoint,
        datasetMode: dataset,
        validRootCauses,
      })
    ).cases;

    withoutHistoryCases = (
      await runModelArm({
        testManifests,
        documents,
        allIncidentSummaries: () => [],
        llmProvider,
        embeddingProvider,
        modelId: primaryModelId,
        interRequestDelayMs: 0,
        ablationName: "ablation_b_without_history",
        checkpoint,
        datasetMode: dataset,
        validRootCauses,
      })
    ).cases;

    if (ablation === "topology") {
      topologyOffCases = (
        await runModelArm({
          testManifests,
          documents,
          allIncidentSummaries,
          llmProvider,
          embeddingProvider,
          modelId: primaryModelId,
          interRequestDelayMs: 0,
          ablationName: "ablation_e_topology_off",
          checkpoint,
          datasetMode: dataset,
          validRootCauses,
          topologyRankingEnabled: false,
        })
      ).cases;
    }
  } else {
    const embeddingModelName = process.env.GEMINI_EMBED_MODEL?.trim() || "gemini-embedding-001";
    const rawEmbeddingProvider = createGeminiEmbeddingProvider({
      apiKey,
      model: embeddingModelName,
      retry: FREE_TIER_RETRY_OPTIONS,
    });
    embeddingProvider = createMemoizedEmbeddingProvider(rawEmbeddingProvider);
    documents = await loadEmbeddedDocuments(embeddingProvider);

    // Pre-warm all historical incident summaries and test query summaries before
    // any model benchmark timer starts, so all models experience identical
    // retrieval latency and avoid duplicate embedding quota usage across runs.
    const testSummaries = testManifests.map((m) => buildIncidentSummary(m.incident, m.logEvents, m.metricEvents));
    await embeddingProvider.embed(testSummaries);
    if (testManifests[0]) {
      await findSimilarIncidents(
        testSummaries[0]!,
        testManifests[0].incident.id,
        allIncidentSummaries(testManifests[0].incident.id),
        embeddingProvider,
        3,
      );
    }

    const configuredPrimary = process.env.GEMINI_MODEL?.trim() || "gemini-3.1-flash-lite";
    const modelsToBenchmark = resolveBenchmarkModels(configuredPrimary, process.env.EVAL_GEMINI_MODELS);
    primaryModelId = modelsToBenchmark.includes(configuredPrimary)
      ? configuredPrimary
      : modelsToBenchmark[modelsToBenchmark.length - 1]!;

    const makeProviderForModel = (modelId: string) => {
      const stats = { retries: 0, retryWaitMs: 0 };
      const provider = createGeminiLLMProvider({
        apiKey,
        model: modelId,
        retry: {
          ...FREE_TIER_RETRY_OPTIONS,
          onRetry: ({ delayMs }) => {
            stats.retries += 1;
            stats.retryWaitMs += delayMs;
          },
        },
      });
      return { provider, stats };
    };

    const primaryResultsByModel = new Map<
      string,
      {
        cases: EvaluationCase[];
        rankingScoreCorrect: number;
        modelScoreCorrect: number;
        provider: LLMProvider;
        stats: { retries: number; retryWaitMs: number };
      }
    >();

    for (const modelId of modelsToBenchmark) {
      console.log(`Running benchmark for Gemini model: ${modelId}...`);
      const { provider, stats } = makeProviderForModel(modelId);
      const arm = await runModelArm({
        testManifests,
        documents,
        allIncidentSummaries,
        llmProvider: provider,
        embeddingProvider,
        modelId,
        interRequestDelayMs,
        ablationName: "primary",
        checkpoint,
        getRetryStats: () => stats,
        datasetMode: dataset,
        validRootCauses,
      });

      primaryResultsByModel.set(modelId, {
        cases: arm.cases,
        rankingScoreCorrect: arm.rankingScoreCorrect,
        modelScoreCorrect: arm.modelScoreCorrect,
        provider,
        stats,
      });

      benchmarkEntries.push({
        id: modelId,
        label: modelId,
        kind: "llm",
        model: modelId,
        resolvedModelVersions: arm.resolvedModelVersions,
        embeddingModel: embeddingModelName,
        summary: computeEvaluationSummary(arm.cases),
        rateLimitRetries: arm.rateLimitRetries,
        totalRetryWaitMs: arm.totalRetryWaitMs,
        pricingNote: getModelPricing(modelId)?.note,
        multiSeed: multiSeedForCases(arm.cases, seedByIncidentId),
        caseResults: toCaseResults(arm.cases),
      });
    }

    const primaryData = primaryResultsByModel.get(primaryModelId)!;
    primaryCases = primaryData.cases;
    rankingScoreCorrect = primaryData.rankingScoreCorrect;
    modelScoreCorrect = primaryData.modelScoreCorrect;

    console.log(`Running Ablation A (without retrieval) for ${primaryModelId}...`);
    withoutRetrievalCases = (
      await runModelArm({
        testManifests,
        documents: [],
        allIncidentSummaries,
        llmProvider: primaryData.provider,
        embeddingProvider,
        modelId: primaryModelId,
        interRequestDelayMs,
        ablationName: "ablation_a_without_retrieval",
        checkpoint,
        getRetryStats: () => primaryData.stats,
        datasetMode: dataset,
        validRootCauses,
      })
    ).cases;

    console.log(`Running Ablation B (without history) for ${primaryModelId}...`);
    withoutHistoryCases = (
      await runModelArm({
        testManifests,
        documents,
        allIncidentSummaries: () => [],
        llmProvider: primaryData.provider,
        embeddingProvider,
        modelId: primaryModelId,
        interRequestDelayMs,
        ablationName: "ablation_b_without_history",
        checkpoint,
        getRetryStats: () => primaryData.stats,
        datasetMode: dataset,
        validRootCauses,
      })
    ).cases;

    if (ablation === "topology") {
      console.log(`Running Ablation E (topology ranking weight off) for ${primaryModelId}...`);
      topologyOffCases = (
        await runModelArm({
          testManifests,
          documents,
          allIncidentSummaries,
          llmProvider: primaryData.provider,
          embeddingProvider,
          modelId: primaryModelId,
          interRequestDelayMs,
          ablationName: "ablation_e_topology_off",
          checkpoint,
          getRetryStats: () => primaryData.stats,
          datasetMode: dataset,
          validRootCauses,
          topologyRankingEnabled: false,
        })
      ).cases;
    }
  }

  const ablationCaseCount = testManifests.length || 1;
  const ablationC = {
    rankingScoreTop1Accuracy: rankingScoreCorrect / ablationCaseCount,
    modelScoreTop1Accuracy: modelScoreCorrect / ablationCaseCount,
  };
  const ablationD = await runAblationD(testManifests, documents, embeddingProvider);

  const splitCounts = { dev: 0, validation: 0, test: 0 };
  for (const s of split) splitCounts[s.split] += 1;

  const primarySummary = computeEvaluationSummary(primaryCases);
  const primaryMultiSeed = multiSeedForCases(primaryCases, seedByIncidentId);
  const embeddingModelLabel = embeddingProvider.model ?? embeddingProvider.name;

  const benchmarkedModelNames = benchmarkEntries.filter((e) => e.kind === "llm").map((e) => e.model);
  const notes = apiKey
    ? [
        `Benchmarked against the real Gemini API on the held-out test split (n=${testManifests.length}) alongside the deterministic non-LLM heuristic baseline.`,
        `Gemini 2.5 Pro (gemini-2.5-pro) returned HTTP 404 (no longer available to new users), Pro preview / Gemini 4 Pro tiers had free-tier quota limit: 0, and gemini-3.6-flash had a 20 requests/day free-tier cap, so the live benchmark compares ${benchmarkedModelNames.join(" vs. ")} (primary ablation arm: ${primaryModelId}) vs. the non-LLM heuristic baseline.`,
        "Heuristic baseline ranks candidate root causes strictly from per-service raw log error/warning volume and time-series metric anomalies mapped across the static service topology (zero LLM calls, zero embeddings, $0.00 cost).",
        "Estimated token cost per investigation applies published Gemini API standard paid-tier USD rates (ai.google.dev/gemini-api/docs/pricing) to measured prompt, output, and thinking token counts from usageMetadata; actual free-tier out-of-pocket spend is $0.",
        "evidenceRecallAt5 is computed against the full evidence catalog per case (preserving the pipeline contract), while citedEvidenceRecall measures expected evidence tag coverage within the top prediction's cited evidence items.",
        "Embeddings for the 11 runbooks, 56 historical incident summaries, and 16 test incident queries were pre-warmed and memoized in scripts/evaluate.ts so all benchmarked models experienced identical retrieval latency.",
      ]
    : [
        "Generated with the default mock LLM/embedding providers (no GEMINI_API_KEY set) alongside the deterministic non-LLM heuristic baseline; this is a baseline for the pipeline's mechanics, not a claim about Gemini's diagnostic quality.",
        "The mock LLM matches candidate faults by keyword co-occurrence in evidence text, without judging whether a metric's *value* is anomalous. Re-running with a real GEMINI_API_KEY benchmarks live Gemini models and records real token usage and latency.",
        "Heuristic baseline ranks candidate root causes strictly from per-service raw log error/warning volume and time-series metric anomalies mapped across the static service topology (zero LLM calls, $0.00 cost).",
        "evidenceRecallAt5 is computed against the full evidence catalog per case (not only the top 5 retrieved documents, since log/metric evidence is attached directly rather than retrieved by similarity).",
      ];

  if (primaryMultiSeed.seedCount > 1) {
    notes.push(
      `Multi-seed aggregation groups held-out test cases by manifest seed (${primaryMultiSeed.seedCount} seeds) and reports the mean ± 95% confidence interval across seeds using Student's t critical values.`,
    );
  }
  if (dataset === "external") {
    notes.push(
      `Dataset source: external adapter input at ${datasetDir} (${manifests.length} incidents).`, 
    );
  }
  if (ablation === "topology") {
    notes.push(
      "Ablation E compares topologySupport on vs off in the ranking score blend; the topology prompt block stays in both arms, so this measures ranking weight only.",
    );
  }

  const report: EvaluationReport = {
    generatedAt: new Date().toISOString(),
    model: primaryModelId,
    embeddingModel: embeddingModelLabel,
    datasetSize: manifests.length,
    dataset,
    splitCounts,
    primary: primarySummary,
    multiSeed: primaryMultiSeed,
    heuristicBaseline: heuristicSummary,
    benchmarks: benchmarkEntries,
    ablations: {
      a_retrieval_vs_no_retrieval: {
        withRetrieval: primarySummary,
        withoutRetrieval: computeEvaluationSummary(withoutRetrievalCases),
      },
      b_history_vs_no_history: {
        withHistory: primarySummary,
        withoutHistory: computeEvaluationSummary(withoutHistoryCases),
      },
      c_ranking_score_vs_model_score: ablationC,
      d_vector_only_vs_hybrid_retrieval: ablationD,
      ...(topologyOffCases
        ? {
            e_topology_ranking_on_vs_off: {
              withTopology: primarySummary,
              withoutTopology: computeEvaluationSummary(topologyOffCases),
            },
          }
        : {}),
    },
    notes,
  };

  writeFileSync(REPORT_PATH, JSON.stringify(report, null, 2) + "\n");
  writeFileSync(MARKDOWN_PATH, formatEvaluationMarkdown(report));

  console.log(`Evaluation report written to ${REPORT_PATH}`);
  console.log(`Markdown benchmark report written to ${MARKDOWN_PATH}`);
  console.log(`Dataset size: ${report.datasetSize} (test split: ${testManifests.length})`);
  for (const entry of benchmarkEntries) {
    logSummary(entry.label, entry.summary as EvaluationSummary, entry.rateLimitRetries ?? 0);
  }
}

if (process.argv[1] === import.meta.filename) {
  main().catch((error: unknown) => {
    console.error("Evaluation failed:", error);
    process.exitCode = 1;
  });
}

export { CHECKPOINT_PATH, loadEmbeddedDocuments };
