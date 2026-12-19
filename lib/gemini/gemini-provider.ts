import { z } from "zod";
import { buildActionsPrompt, buildCandidatesPrompt, buildVerifyPrompt } from "@/lib/gemini/prompts";
import type {
  EmbeddingProvider,
  GenerateActionsInput,
  GenerateActionsOutput,
  GenerateCandidatesInput,
  GenerateCandidatesOutput,
  LLMProvider,
  TokenUsage,
  VerifyCandidateInput,
  VerifyCandidateOutput,
} from "@/lib/gemini/types";

const GEMINI_API_BASE_URL = "https://generativelanguage.googleapis.com/v1beta";
const RETRYABLE_STATUS_CODES = new Set([429, 500, 502, 503, 504]);

type FetchFn = typeof fetch;

export interface GeminiRetryOptions {
  maxRetries?: number;
  /** Maximum retries on per-attempt timeout/abort errors (defaults to 1 outside demo mode). */
  maxTimeoutRetries?: number;
  initialDelayMs?: number;
  maxDelayMs?: number;
  maxServerRetryDelayMs?: number;
  jitterRatio?: number;
  timeoutMs?: number;
  /** Overall budget across all attempts and backoff waits for one API call. */
  overallDeadlineMs?: number;
  sleepImpl?: (ms: number) => Promise<void>;
  onRetry?: (info: { attempt: number; status?: number; delayMs: number; reason: string }) => void;
}

const DEFAULT_RETRY_OPTIONS: Required<Omit<GeminiRetryOptions, "onRetry">> = {
  maxRetries: 2,
  maxTimeoutRetries: 1,
  initialDelayMs: 250,
  maxDelayMs: 8_000,
  maxServerRetryDelayMs: 10_000,
  jitterRatio: 0.2,
  // Stay well inside Vercel's 60s function limit: one hanging attempt aborts
  // after 12s and all retries/backoff for one call share a 38s budget.
  timeoutMs: 12_000,
  overallDeadlineMs: 38_000,
  sleepImpl: (ms: number) => new Promise((resolve) => setTimeout(resolve, ms)),
};

const rawCandidateSchema = z.object({
  rootCause: z.string(),
  score: z.number().min(0).max(1),
  supportingEvidenceIds: z.array(z.string()),
  contradictingEvidenceIds: z.array(z.string()),
});

const candidatesResponseSchema = z.object({ candidates: z.array(rawCandidateSchema) });
const verifyResponseSchema = z.object({ confirmedEvidenceIds: z.array(z.string()) });
const actionsResponseSchema = z.object({ actions: z.array(z.string()) });

function parseDurationMs(text: string): number | null {
  const match = text.match(/(?:(\d+)h)?(?:(\d+)m)?(\d+(?:\.\d+)?)s/i);
  if (!match) return null;
  const hours = Number(match[1] ?? 0);
  const minutes = Number(match[2] ?? 0);
  const seconds = Number(match[3] ?? 0);
  const totalMs = Math.ceil((hours * 3600 + minutes * 60 + seconds) * 1000);
  return Number.isFinite(totalMs) && totalMs > 0 ? totalMs : null;
}

function parseServerRetryDelayMs(response: Response, errorText: string): number | null {
  const retryAfterHeader = response.headers?.get?.("retry-after");
  if (retryAfterHeader) {
    const numericSeconds = Number(retryAfterHeader);
    if (Number.isFinite(numericSeconds) && numericSeconds >= 0) {
      return Math.ceil(numericSeconds * 1000);
    }
    const parsedDate = Date.parse(retryAfterHeader);
    if (Number.isFinite(parsedDate)) {
      return Math.max(0, parsedDate - Date.now());
    }
  }

  const retryDelayMatch = errorText.match(/"retryDelay"\s*:\s*"([^"]+)"/i);
  if (retryDelayMatch?.[1]) {
    const parsed = parseDurationMs(retryDelayMatch[1]);
    if (parsed !== null) return parsed;
  }

  const proseMatch = errorText.match(/retry in\s+([0-9hms.]+)/i);
  if (proseMatch?.[1]) {
    return parseDurationMs(proseMatch[1]);
  }

  return null;
}

function isPermanentZeroQuota(errorText: string): boolean {
  return /\blimit:\s*0\b/i.test(errorText);
}

export function getErrorName(error: unknown): string {
  if (error instanceof Error) return error.name;
  if (typeof error === "object" && error !== null && "name" in error && typeof error.name === "string") {
    return error.name;
  }
  return "";
}

export function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "object" && error !== null && "message" in error && typeof error.message === "string") {
    return error.message;
  }
  return String(error);
}

export function isAbortOrTimeoutError(error: unknown): boolean {
  const name = getErrorName(error);
  if (name === "AbortError" || name === "TimeoutError") return true;
  const message = getErrorMessage(error);
  return /abort|timed? ?out/i.test(message);
}

function computeBackoffDelayMs(
  opts: Pick<Required<GeminiRetryOptions>, "initialDelayMs" | "maxDelayMs" | "jitterRatio">,
  attempt: number,
  minDelayMs = 0,
): number {
  const expDelay = Math.min(opts.maxDelayMs, opts.initialDelayMs * 2 ** attempt);
  const jitter = Math.round(Math.random() * opts.jitterRatio * expDelay);
  return Math.max(expDelay + jitter, minDelayMs);
}

function parseJsonPayload(rawText: string): unknown {
  const trimmed = rawText.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return JSON.parse(fenced ? fenced[1]! : trimmed);
}

/**
 * Normalizes bare top-level JSON arrays into the expected wrapper object
 * before Zod validation. Lightweight models occasionally emit `[...]` directly
 * instead of `{"candidates":...}`, `{"confirmedEvidenceIds":...}`, or
 * `{"actions":...}` when `responseSchema` is omitted for Gemini/Gemma compatibility.
 */
function parseWrappedResponse<T extends Record<string, unknown>>(
  rawText: string,
  wrapperKey: string,
  schema: z.ZodType<T>,
): T {
  const payload = parseJsonPayload(rawText);
  const normalized = Array.isArray(payload) ? { [wrapperKey]: payload } : payload;
  return schema.parse(normalized);
}

async function fetchWithRetry(
  fetchImpl: FetchFn,
  url: string,
  init: RequestInit,
  operation: string,
  retryOptions: GeminiRetryOptions = {},
): Promise<Response> {
  const opts = { ...DEFAULT_RETRY_OPTIONS, ...retryOptions };
  const deadlineAt = Date.now() + opts.overallDeadlineMs;
  const timeoutError = () =>
    new Error(`Gemini ${operation} timed out after ${opts.overallDeadlineMs}ms (overall deadline)`);
  let timeoutRetries = 0;

  for (let attempt = 0; attempt <= opts.maxRetries; attempt += 1) {
    const remainingMs = deadlineAt - Date.now();
    if (remainingMs <= 0) {
      console.error(`Gemini ${operation} exceeded overall deadline of ${opts.overallDeadlineMs}ms`);
      throw timeoutError();
    }
    const attemptTimeoutMs = Math.max(1, Math.min(opts.timeoutMs, remainingMs));
    const timeoutController = !init.signal && attemptTimeoutMs > 0 ? new AbortController() : undefined;
    const timeoutTimer =
      timeoutController !== undefined
        ? setTimeout(() => {
            timeoutController.abort(new DOMException("The operation was aborted due to timeout", "TimeoutError"));
          }, attemptTimeoutMs)
        : undefined;
    const signal = init.signal ?? timeoutController?.signal;

    let response: Response;
    try {
      try {
        response = await fetchImpl(url, signal ? { ...init, signal } : init);
      } finally {
        if (timeoutTimer !== undefined) clearTimeout(timeoutTimer);
      }
    } catch (error) {
      const errorMessage = getErrorMessage(error);
      if (isAbortOrTimeoutError(error)) {
        const callerAborted = Boolean(init.signal?.aborted);
        const canRetryTimeout =
          !callerAborted &&
          timeoutRetries < opts.maxTimeoutRetries &&
          attempt < opts.maxRetries &&
          Date.now() < deadlineAt;

        if (!canRetryTimeout) {
          console.error(`Gemini ${operation} timed out or aborted: ${errorMessage}`);
          throw timeoutError();
        }

        timeoutRetries += 1;
        const delayMs = computeBackoffDelayMs(opts, attempt);
        if (Date.now() + delayMs >= deadlineAt) {
          console.error(`Gemini ${operation} timed out before next retry (deadline ${opts.overallDeadlineMs}ms)`);
          throw timeoutError();
        }
        opts.onRetry?.({
          attempt: attempt + 1,
          delayMs,
          reason: "timeout",
        });
        console.warn(
          `Gemini ${operation} timed out; retrying attempt ${attempt + 1}/${opts.maxRetries} in ${delayMs}ms`,
        );
        await opts.sleepImpl(delayMs);
        continue;
      }

      const isLastAttempt = attempt >= opts.maxRetries || Date.now() >= deadlineAt;
      if (isLastAttempt) {
        if (Date.now() >= deadlineAt) {
          console.error(`Gemini ${operation} exceeded overall deadline: ${errorMessage}`);
          throw timeoutError();
        }
        throw error;
      }
      const delayMs = computeBackoffDelayMs(opts, attempt);
      if (Date.now() + delayMs >= deadlineAt) {
        console.error(`Gemini ${operation} timed out before next retry (deadline ${opts.overallDeadlineMs}ms)`);
        throw timeoutError();
      }
      opts.onRetry?.({
        attempt: attempt + 1,
        delayMs,
        reason: errorMessage || "network error",
      });
      console.warn(`Gemini ${operation} network error; retrying attempt ${attempt + 1}/${opts.maxRetries} in ${delayMs}ms`);
      await opts.sleepImpl(delayMs);
      continue;
    }

    if (response.ok) {
      return response;
    }

    const errorText = await response.text();
    const serverDelayMs = parseServerRetryDelayMs(response, errorText);
    const permanentZeroQuota = response.status === 429 && isPermanentZeroQuota(errorText);
    const excessiveServerWait = serverDelayMs !== null && serverDelayMs > opts.maxServerRetryDelayMs;

    if (
      RETRYABLE_STATUS_CODES.has(response.status) &&
      !permanentZeroQuota &&
      !excessiveServerWait &&
      attempt < opts.maxRetries
    ) {
      const delayMs = computeBackoffDelayMs(opts, attempt, serverDelayMs ?? 0);
      if (Date.now() + delayMs >= deadlineAt) {
        console.error(`Gemini ${operation} returned ${response.status} but retry wait exceeds deadline (${opts.overallDeadlineMs}ms)`);
        throw new Error(`Gemini ${operation} failed with status ${response.status} (retry would exceed ${opts.overallDeadlineMs}ms deadline)`);
      }
      opts.onRetry?.({
        attempt: attempt + 1,
        status: response.status,
        delayMs,
        reason: `HTTP ${response.status}`,
      });
      console.warn(
        `Gemini ${operation} returned ${response.status}; retrying attempt ${attempt + 1}/${opts.maxRetries} in ${delayMs}ms`,
      );
      await opts.sleepImpl(delayMs);
      continue;
    }

    // Full response body (which can include upstream error detail we don't
    // want reaching the browser) is logged server-side only. The thrown
    // message keeps the status code -- callers like
    // app/api/incidents/[id]/investigate/route.ts's isUpstreamQuotaError()
    // regex-match on it to detect a 429 -- but never the body text.
    console.error(`Gemini ${operation} failed: ${response.status} ${errorText}`);
    throw new Error(`Gemini ${operation} failed with status ${response.status}`);
  }

  throw new Error(`Gemini ${operation} failed after retries`);
}

interface GenerateContentResponseBody {
  candidates?: Array<{ content?: { parts?: Array<{ text?: string; thought?: boolean }> } }>;
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
    thoughtsTokenCount?: number;
    totalTokenCount?: number;
  };
  modelVersion?: string;
}

interface GenerateContentResult {
  text: string;
  usage?: TokenUsage;
  modelVersion?: string;
}

async function callGenerateContent(
  fetchImpl: FetchFn,
  apiKey: string,
  model: string,
  prompt: string,
  retryOptions?: GeminiRetryOptions,
): Promise<GenerateContentResult> {
  const response = await fetchWithRetry(
    fetchImpl,
    `${GEMINI_API_BASE_URL}/models/${model}:generateContent`,
    {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: { responseMimeType: "application/json" },
      }),
    },
    "generateContent",
    retryOptions,
  );

  const body = (await response.json()) as GenerateContentResponseBody;
  const parts = body.candidates?.[0]?.content?.parts ?? [];
  const answerText = parts
    .filter((part) => !part.thought && typeof part.text === "string")
    .map((part) => part.text ?? "")
    .join("")
    .trim();
  const text = answerText || parts[0]?.text;
  if (!text) {
    throw new Error("Gemini generateContent returned no text");
  }

  const usage: TokenUsage | undefined = body.usageMetadata
    ? {
        promptTokens: body.usageMetadata.promptTokenCount ?? 0,
        completionTokens: body.usageMetadata.candidatesTokenCount ?? 0,
        thinkingTokens: body.usageMetadata.thoughtsTokenCount ?? 0,
        totalTokens:
          body.usageMetadata.totalTokenCount ??
          (body.usageMetadata.promptTokenCount ?? 0) +
            (body.usageMetadata.candidatesTokenCount ?? 0) +
            (body.usageMetadata.thoughtsTokenCount ?? 0),
      }
    : undefined;

  return { text, usage, modelVersion: body.modelVersion };
}

export interface GeminiLLMProviderOptions {
  apiKey: string;
  model?: string;
  fetchImpl?: FetchFn;
  retry?: GeminiRetryOptions;
}

export function createGeminiLLMProvider({
  apiKey,
  // Google deprecates model names over time (gemini-2.0-flash returned a 404
  // "no longer available" against the real API, pointing callers at
  // gemini-3.6-flash) -- override via GEMINI_MODEL if this default has
  // gone stale again by the time you're reading this.
  model = "gemini-3.6-flash",
  fetchImpl = fetch,
  retry,
}: GeminiLLMProviderOptions): LLMProvider {
  async function generateStructured<T extends Record<string, unknown>>(
    prompt: string,
    wrapperKey: string,
    schema: z.ZodType<T>,
  ): Promise<T & { usage?: TokenUsage; modelVersion?: string }> {
    const { text, usage, modelVersion } = await callGenerateContent(fetchImpl, apiKey, model, prompt, retry);
    const parsed = parseWrappedResponse(text, wrapperKey, schema);
    return { ...parsed, ...(usage ? { usage } : {}), ...(modelVersion ? { modelVersion } : {}) };
  }

  return {
    name: "gemini",
    model,

    generateCandidates(input: GenerateCandidatesInput): Promise<GenerateCandidatesOutput> {
      return generateStructured(buildCandidatesPrompt(input), "candidates", candidatesResponseSchema);
    },

    verifyCandidate(input: VerifyCandidateInput): Promise<VerifyCandidateOutput> {
      return generateStructured(buildVerifyPrompt(input), "confirmedEvidenceIds", verifyResponseSchema);
    },

    generateActions(input: GenerateActionsInput): Promise<GenerateActionsOutput> {
      return generateStructured(buildActionsPrompt(input), "actions", actionsResponseSchema);
    },
  };
}

// Must match the `vector(768)` column declared in
// supabase/migrations/0001_init.sql. gemini-embedding-001 defaults to 3072
// dimensions if outputDimensionality is unspecified -- without this, a
// deployment with both GEMINI_API_KEY and SUPABASE_URL set would hit a
// pgvector dimension-mismatch error on the first real upsertDocument call.
const EMBEDDING_DIMENSIONS = 768;

function l2Normalize(vector: number[]): number[] {
  const magnitude = Math.sqrt(vector.reduce((sum, v) => sum + v * v, 0));
  if (magnitude === 0) return vector;
  return vector.map((v) => v / magnitude);
}

export interface GeminiEmbeddingProviderOptions {
  apiKey: string;
  model?: string;
  fetchImpl?: FetchFn;
  retry?: GeminiRetryOptions;
}

export function createGeminiEmbeddingProvider({
  apiKey,
  model = "gemini-embedding-001",
  fetchImpl = fetch,
  retry,
}: GeminiEmbeddingProviderOptions): EmbeddingProvider {
  return {
    name: "gemini",
    model,

    async embed(texts: string[]): Promise<number[][]> {
      const response = await fetchWithRetry(
        fetchImpl,
        `${GEMINI_API_BASE_URL}/models/${model}:batchEmbedContents`,
        {
          method: "POST",
          headers: { "content-type": "application/json", "x-goog-api-key": apiKey },
          body: JSON.stringify({
            requests: texts.map((text) => ({
              model: `models/${model}`,
              content: { parts: [{ text }] },
              outputDimensionality: EMBEDDING_DIMENSIONS,
            })),
          }),
        },
        "batchEmbedContents",
        retry,
      );

      const body = (await response.json()) as { embeddings?: Array<{ values?: number[] }> };
      const embeddings = body.embeddings ?? [];
      if (embeddings.length !== texts.length) {
        throw new Error(`Gemini batchEmbedContents returned ${embeddings.length} embeddings for ${texts.length} inputs`);
      }
      // Only the API's default (3072-dim, unspecified outputDimensionality)
      // response is documented as pre-normalized to unit length; requesting
      // a non-default dimensionality like 768 may not be. Re-normalizing an
      // already-unit vector is a no-op, so this is safe either way and
      // keeps cosine similarity meaningful downstream.
      return embeddings.map((e) => l2Normalize(e.values ?? []));
    },
  };
}
