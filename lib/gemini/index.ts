import type { EmbeddingProvider, LLMProvider } from "@/lib/gemini/types";
import { createMockEmbeddingProvider, createMockLLMProvider } from "@/lib/gemini/mock-provider";
import { createGeminiEmbeddingProvider, createGeminiLLMProvider } from "@/lib/gemini/gemini-provider";
import { isDemoMode } from "@/lib/config/demo-mode";

let cachedLLM: LLMProvider | null = null;
let cachedEmbedding: EmbeddingProvider | null = null;

/**
 * True for upstream Gemini quota / rate-limit failures (the provider throws
 * `Gemini <op> failed with status 429`).
 */
export function isGeminiQuotaError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /\b429\b|resource_exhausted|quota|rate.?limit/i.test(message);
}

/**
 * True for transient upstream failures that should trigger demo-mode fallback:
 * quota/rate limits, 5xx responses (e.g. 503), timeouts, and network errors.
 * Non-demo deployments stay strict and never use this fallback.
 */
export function isGeminiTransientError(error: unknown): boolean {
  if (isGeminiQuotaError(error)) return true;
  const message = error instanceof Error ? error.message : String(error);
  const name = error instanceof Error ? error.name : "";
  if (name === "TimeoutError" || name === "AbortError") return true;
  return /\b5\d\d\b|timed? ?out|abort|network|fetch failed|ECONN|ENOTFOUND|ETIMEDOUT|ECONNRESET|socket hang up/i.test(
    message,
  );
}

/** Short user-visible reason for a demo-mode fallback. */
export function getGeminiFallbackReason(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const statusMatch = message.match(/\b(5\d\d)\b/);
  if (/\b503\b/.test(message)) return "Gemini 503 — fell back to mock";
  if (statusMatch?.[1]) return `Gemini ${statusMatch[1]} — fell back to mock`;
  if (isGeminiQuotaError(error)) return "Gemini 429 quota/rate limit — fell back to mock";
  if (/timed? ?out|abort|timeout/i.test(message)) return "Gemini timeout — fell back to mock";
  return "Gemini network error — fell back to mock";
}

/**
 * Wraps a real provider so that, when demo mode is on, a transient upstream
 * failure (quota/rate limit, 5xx, timeout, or network error) falls back to the
 * deterministic mock provider instead of failing or hanging. After the first
 * fallback, later calls on the same provider go straight to the mock.
 * Other errors still propagate unchanged.
 */
function withTransientFallback<T extends object>(primary: T, fallback: T): T {
  let usingFallback = false;
  let fallbackReason: string | undefined;

  const proxy = new Proxy(primary, {
    get(target, prop, receiver) {
      if (prop === "fallbackReason") return fallbackReason;
      if (usingFallback) {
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
        try {
          return await (value as (...fnArgs: unknown[]) => unknown).apply(target, args);
        } catch (error) {
          if (typeof fallbackValue === "function" && isGeminiTransientError(error)) {
            usingFallback = true;
            fallbackReason = getGeminiFallbackReason(error);
            console.warn(
              `${fallbackReason} (DEMO_MODE): ${
                error instanceof Error ? error.message : String(error)
              }`,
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

  const primary = createGeminiLLMProvider({ apiKey, model: process.env.GEMINI_MODEL });
  cachedLLM = isDemoMode() ? withTransientFallback(primary, createMockLLMProvider()) : primary;
  return cachedLLM;
}

export function getEmbeddingProvider(): EmbeddingProvider {
  if (cachedEmbedding) return cachedEmbedding;

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    cachedEmbedding = createMockEmbeddingProvider();
    return cachedEmbedding;
  }

  const primary = createGeminiEmbeddingProvider({ apiKey, model: process.env.GEMINI_EMBED_MODEL });
  cachedEmbedding = isDemoMode() ? withTransientFallback(primary, createMockEmbeddingProvider()) : primary;
  return cachedEmbedding;
}

export function resetProvidersForTests(): void {
  cachedLLM = null;
  cachedEmbedding = null;
}
