import { cosineSimilarity } from "@/lib/retrieval/cosine";
import { isDemoMode } from "@/lib/config/demo-mode";
import type { EmbeddingProvider } from "@/lib/gemini/types";
import type { Incident } from "@/lib/types";

export interface SimilarIncident {
  incident: Incident;
  similarity: number;
}

export interface SimilarIncidentsResult {
  similar: SimilarIncident[];
  usedMockEmbeddings: boolean;
}

interface CachedEmbedding {
  vector: number[];
  isMock: boolean;
}

// Content-addressed by the exact summary text, so a cache hit is always
// correct: if an incident's summary ever changed, that's simply a new key
// (a miss), never a stale read. Incident summaries in this app are
// immutable once generated (resolved incidents in a static dataset), so in
// practice every entry is a permanent hit after the first computation.
//
// Each entry also records whether it came from the deterministic mock provider
// so callers (e.g. SimilarIncidentsPreview) honestly report mock embeddings when
// seed:demo or fallback vectors are reused even if GEMINI_API_KEY is set.
const embeddingCache = new Map<string, CachedEmbedding>();

export function resetSimilarIncidentsCacheForTests(): void {
  embeddingCache.clear();
}

function isMockEmbeddingProvider(provider: EmbeddingProvider): boolean {
  return provider.name === "mock" || Boolean(provider.fallbackReason);
}

export async function findSimilarIncidentsDetailed(
  targetSummary: string,
  targetIncidentId: string,
  candidates: Array<{ incident: Incident; summary: string }>,
  embeddingProvider: EmbeddingProvider,
  topK: number,
): Promise<SimilarIncidentsResult> {
  const providerIsMockBefore = isMockEmbeddingProvider(embeddingProvider);
  const demo = isDemoMode();
  const others = candidates.filter((c) => c.incident.id !== targetIncidentId);
  if (others.length === 0) {
    return { similar: [], usedMockEmbeddings: providerIsMockBefore || demo };
  }

  const allTexts = [targetSummary, ...others.map((c) => c.summary)];
  // Outside demo mode, a live embedding provider should refresh any mock-cached
  // entry rather than silently serving mock vectors. In DEMO_MODE=true, reuse
  // cached seed:demo mock vectors and surface usedMockEmbeddings=true.
  const uncachedTexts = [
    ...new Set(
      allTexts.filter((text) => {
        const cached = embeddingCache.get(text);
        if (!cached) return true;
        return !demo && !providerIsMockBefore && cached.isMock;
      }),
    ),
  ];

  if (uncachedTexts.length > 0) {
    const freshVectors = await embeddingProvider.embed(uncachedTexts);
    const embedWasMock = isMockEmbeddingProvider(embeddingProvider);
    uncachedTexts.forEach((text, index) => {
      const vector = freshVectors[index];
      if (vector) embeddingCache.set(text, { vector, isMock: embedWasMock });
    });
  }

  const targetEntry = embeddingCache.get(targetSummary);
  if (!targetEntry) {
    return { similar: [], usedMockEmbeddings: isMockEmbeddingProvider(embeddingProvider) || demo };
  }

  const usedMockEmbeddings =
    isMockEmbeddingProvider(embeddingProvider) ||
    allTexts.some((text) => embeddingCache.get(text)?.isMock === true);

  const similar = others
    .map((candidate) => ({
      incident: candidate.incident,
      similarity: cosineSimilarity(targetEntry.vector, embeddingCache.get(candidate.summary)?.vector ?? []),
    }))
    .sort((a, b) => b.similarity - a.similarity)
    .slice(0, topK);

  return { similar, usedMockEmbeddings };
}

export async function findSimilarIncidents(
  targetSummary: string,
  targetIncidentId: string,
  candidates: Array<{ incident: Incident; summary: string }>,
  embeddingProvider: EmbeddingProvider,
  topK: number,
): Promise<SimilarIncident[]> {
  const { similar } = await findSimilarIncidentsDetailed(
    targetSummary,
    targetIncidentId,
    candidates,
    embeddingProvider,
    topK,
  );
  return similar;
}
