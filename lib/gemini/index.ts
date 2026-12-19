import type { EmbeddingProvider, LLMProvider } from "@/lib/gemini/types";
import { createMockEmbeddingProvider, createMockLLMProvider } from "@/lib/gemini/mock-provider";
import { createGeminiEmbeddingProvider, createGeminiLLMProvider } from "@/lib/gemini/gemini-provider";
import { isDemoMode } from "@/lib/config/demo-mode";

let cachedLLM: LLMProvider | null = null;
let cachedEmbedding: EmbeddingProvider | null = null;

/**
 * True for upstream Gemini quota / rate-limit failures (the provider throws
 * `Gemini <op> failed with status 429`). Used by demo-mode fallback.
 */
export function isGeminiQuotaError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /\b429\b|resource_exhausted|quota|rate.?limit/i.test(message);
}

/**
 * Wraps a real provider so that, when demo mode is on, a live quota /
 * rate-limit error falls back to the deterministic mock provider instead of
 * failing the investigation. Other errors still propagate unchanged.
 */
function withQuotaFallback<T extends object>(primary: T, fallback: T): T {
  return new Proxy(primary, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver);
      if (typeof value !== "function") return value;
      const fallbackValue = Reflect.get(fallback, prop, fallback);
      return async (...args: unknown[]) => {
        try {
          return await (value as (...fnArgs: unknown[]) => unknown).apply(target, args);
        } catch (error) {
          if (typeof fallbackValue === "function" && isGeminiQuotaError(error)) {
            console.warn(
              `Gemini quota/rate-limit error; falling back to the deterministic mock provider (DEMO_MODE): ${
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
}

export function getLLMProvider(): LLMProvider {
  if (cachedLLM) return cachedLLM;

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    cachedLLM = createMockLLMProvider();
    return cachedLLM;
  }

  const primary = createGeminiLLMProvider({ apiKey, model: process.env.GEMINI_MODEL });
  cachedLLM = isDemoMode() ? withQuotaFallback(primary, createMockLLMProvider()) : primary;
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
  cachedEmbedding = isDemoMode() ? withQuotaFallback(primary, createMockEmbeddingProvider()) : primary;
  return cachedEmbedding;
}

export function resetProvidersForTests(): void {
  cachedLLM = null;
  cachedEmbedding = null;
}
