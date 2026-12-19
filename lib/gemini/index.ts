import type { EmbeddingProvider, LLMProvider } from "@/lib/gemini/types";
import { createMockEmbeddingProvider, createMockLLMProvider } from "@/lib/gemini/mock-provider";
import {
  createGeminiEmbeddingProvider,
  createGeminiLLMProvider,
  getErrorMessage,
  isAbortOrTimeoutError,
  type GeminiRetryOptions,
} from "@/lib/gemini/gemini-provider";
import { isDemoMode } from "@/lib/config/demo-mode";

let cachedLLM: LLMProvider | null = null;
let cachedEmbedding: EmbeddingProvider | null = null;

/**
 * In demo mode, abort a stalled upstream Gemini call after 10s with zero
 * timeout retries so the pipeline fails over to the mock provider within
 * ~10–12s instead of burning 3×12s (~38s) per stage.
 */
export const DEMO_GEMINI_RETRY_OPTIONS: GeminiRetryOptions = {
  maxRetries: 2,
  maxTimeoutRetries: 0,
  timeoutMs: 10_000,
  overallDeadlineMs: 12_000,
};

const DEFAULT_FALLBACK_COOLDOWN_MS = 120_000;

/**
 * True for upstream Gemini quota / rate-limit failures (the provider throws
 * `Gemini <op> failed with status 429`).
 */
export function isGeminiQuotaError(error: unknown): boolean {
  const message = getErrorMessage(error);
  return /\b429\b|resource_exhausted|quota|rate.?limit/i.test(message);
}

/**
 * True for transient upstream failures that should trigger demo-mode fallback:
 * quota/rate limits, 5xx responses (e.g. 503), timeouts, and network errors.
 * Non-demo deployments stay strict and never use this fallback.
 */
export function isGeminiTransientError(error: unknown): boolean {
  if (isGeminiQuotaError(error) || isAbortOrTimeoutError(error)) return true;
  const message = getErrorMessage(error);
  return /\b5\d\d\b|network|fetch failed|ECONN|ENOTFOUND|ETIMEDOUT|ECONNRESET|socket hang up/i.test(
    message,
  );
}

/** Short user-visible reason for a demo-mode fallback. */
export function getGeminiFallbackReason(error: unknown): string {
  const message = getErrorMessage(error);
  const statusMatch = message.match(/\b(5\d\d)\b/);
  if (/\b503\b/.test(message)) return "Gemini 503 — fell back to mock";
  if (statusMatch?.[1]) return `Gemini ${statusMatch[1]} — fell back to mock`;
  if (isGeminiQuotaError(error)) return "Gemini 429 quota/rate limit — fell back to mock";
  if (isAbortOrTimeoutError(error)) return "Gemini timeout — fell back to mock";
  return "Gemini network error — fell back to mock";
}

/**
 * Wraps a real provider so that, when demo mode is on, a transient upstream
 * failure (quota/rate limit, 5xx, timeout, or network error) falls back to the
 * deterministic mock provider instead of failing or hanging. After the first
 * fallback, later calls within the cooldown window go straight to the mock
 * so subsequent stages in the same investigation do not wait again.
 * Other errors still propagate unchanged.
 */
function withTransientFallback<T extends object>(
  primary: T,
  fallback: T,
  cooldownMs = DEFAULT_FALLBACK_COOLDOWN_MS,
): T {
  let fallbackUntil = 0;
  let fallbackReason: string | undefined;

  const isCircuitOpen = (): boolean => {
    if (fallbackUntil === 0) return false;
    if (Date.now() < fallbackUntil) return true;
    fallbackUntil = 0;
    fallbackReason = undefined;
    return false;
  };

  const proxy = new Proxy(primary, {
    get(target, prop, receiver) {
      const open = isCircuitOpen();
      if (prop === "fallbackReason") return open ? fallbackReason : undefined;
      if (open) {
        const fallbackValue = Reflect.get(fallback, prop, fallback);
        if (typeof fallbackValue === "function") {
          return (...args: unknown[]) =>
            Promise.resolve((fallbackValue as (...fnArgs: unknown[]) => unknown).apply(fallback, args));
        }
        if (prop === "name" || prop === "model") return fallbackValue;
      }
      const value = Reflect.get(target, prop, receiver);
      if (typeof value !== "function") return value;
      const fallbackValue = Reflect.get(fallback, prop, fallback);
      return async (...args: unknown[]) => {
        if (isCircuitOpen() && typeof fallbackValue === "function") {
          return (fallbackValue as (...fnArgs: unknown[]) => unknown).apply(fallback, args);
        }
        try {
          return await (value as (...fnArgs: unknown[]) => unknown).apply(target, args);
        } catch (error) {
          if (typeof fallbackValue === "function" && isGeminiTransientError(error)) {
            fallbackUntil = Date.now() + cooldownMs;
            fallbackReason = getGeminiFallbackReason(error);
            console.warn(
              `${fallbackReason} (DEMO_MODE): ${getErrorMessage(error)}`,
            );
            return (fallbackValue as (...fnArgs: unknown[]) => unknown).apply(fallback, args);
          }
          throw error;
        }
      };
    },
  });

  return proxy;
}

export function getLLMProvider(): LLMProvider {
  if (cachedLLM) return cachedLLM;

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    cachedLLM = createMockLLMProvider();
    return cachedLLM;
  }

  const demo = isDemoMode();
  const primary = createGeminiLLMProvider({
    apiKey,
    model: process.env.GEMINI_MODEL,
    ...(demo ? { retry: DEMO_GEMINI_RETRY_OPTIONS } : {}),
  });
  cachedLLM = demo ? withTransientFallback(primary, createMockLLMProvider()) : primary;
  return cachedLLM;
}

export function getEmbeddingProvider(): EmbeddingProvider {
  if (cachedEmbedding) return cachedEmbedding;

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    cachedEmbedding = createMockEmbeddingProvider();
    return cachedEmbedding;
  }

  const demo = isDemoMode();
  const primary = createGeminiEmbeddingProvider({
    apiKey,
    model: process.env.GEMINI_EMBED_MODEL,
    ...(demo ? { retry: DEMO_GEMINI_RETRY_OPTIONS } : {}),
  });
  cachedEmbedding = demo ? withTransientFallback(primary, createMockEmbeddingProvider()) : primary;
  return cachedEmbedding;
}

export function resetProvidersForTests(): void {
  cachedLLM = null;
  cachedEmbedding = null;
}
