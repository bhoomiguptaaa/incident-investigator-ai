import { cosineSimilarity } from "@/lib/retrieval/cosine";
import type { EmbeddingProvider } from "@/lib/gemini/types";
import type { DocumentRecord } from "@/lib/types";

/**
 * Known scaling limitation: both retrieval functions below fetch every
 * document via Repository.listDocuments() (a plain `select *`, see
 * lib/db/supabase-repository.ts / memory-repository.ts) and compute cosine
 * similarity in application code -- they never issue a vector similarity
 * query against Postgres/pgvector's own HNSW index (supabase/migrations/
 * 0001_init.sql), even though that index exists and is maintained. This is
 * a reasonable choice at this dataset's scale (11 runbook documents) but
 * would not scale to a large document corpus; a real deployment with many
 * documents should instead push similarity search into Postgres via an
 * RPC function (e.g. `embedding <=> query_embedding` ordered/limited in
 * SQL) rather than loading every row into the Node process.
 */

export interface RetrievedDocument {
  document: DocumentRecord;
  vectorSimilarity: number;
  keywordScore: number;
  combinedScore: number;
}

function tokenize(text: string): Set<string> {
  const lower = text.toLowerCase();
  const words = (lower.match(/[a-z0-9]+/g) ?? []).filter((token) => token.length > 2);
  const compounds = (lower.match(/[a-z0-9]+(?:_[a-z0-9]+)+/g) ?? []).filter((token) => token.length > 2);
  return new Set([...words, ...compounds]);
}

function computeIdf(docTokenSets: Set<string>[]): Map<string, number> {
  const docCount = docTokenSets.length;
  const df = new Map<string, number>();
  for (const tokens of docTokenSets) {
    for (const token of tokens) {
      df.set(token, (df.get(token) ?? 0) + 1);
    }
  }
  const idf = new Map<string, number>();
  for (const [token, freq] of df) {
    idf.set(token, Math.log((docCount + 1) / (freq + 1)) + 1);
  }
  return idf;
}

function weightedKeywordOverlap(queryTokens: Set<string>, docTokens: Set<string>, idf: Map<string, number>): number {
  if (queryTokens.size === 0) return 0;
  let matchedWeight = 0;
  let totalWeight = 0;
  for (const token of queryTokens) {
    const weight = idf.get(token) ?? 1;
    totalWeight += weight;
    if (docTokens.has(token)) {
      matchedWeight += weight;
    }
  }
  return totalWeight === 0 ? 0 : matchedWeight / totalWeight;
}

export interface RetrieveVectorOptions {
  docType?: DocumentRecord["docType"];
}

export async function retrieveByVectorOnly(
  query: string,
  documents: DocumentRecord[],
  embeddingProvider: EmbeddingProvider,
  topK: number,
  options: RetrieveVectorOptions = {},
): Promise<RetrievedDocument[]> {
  const filtered = options.docType ? documents.filter((doc) => doc.docType === options.docType) : documents;
  const embeddable = filtered.filter((doc): doc is DocumentRecord & { embedding: number[] } => doc.embedding !== null);
  if (embeddable.length === 0) return [];

  const [queryEmbedding] = await embeddingProvider.embed([query]);
  if (!queryEmbedding) return [];

  return embeddable
    .map((document) => {
      const vectorSimilarity = cosineSimilarity(queryEmbedding, document.embedding);
      return { document, vectorSimilarity, keywordScore: 0, combinedScore: vectorSimilarity };
    })
    .sort((a, b) => b.combinedScore - a.combinedScore)
    .slice(0, topK);
}

export interface RetrieveHybridOptions {
  docType?: DocumentRecord["docType"];
  vectorWeight?: number;
}

export async function retrieveHybrid(
  query: string,
  documents: DocumentRecord[],
  embeddingProvider: EmbeddingProvider,
  topK: number,
  options: RetrieveHybridOptions = {},
): Promise<RetrievedDocument[]> {
  const vectorWeight = options.vectorWeight ?? 0.7;
  const keywordWeight = 1 - vectorWeight;

  const filtered = options.docType ? documents.filter((doc) => doc.docType === options.docType) : documents;
  const embeddable = filtered.filter((doc): doc is DocumentRecord & { embedding: number[] } => doc.embedding !== null);
  if (embeddable.length === 0) return [];

  const [queryEmbedding] = await embeddingProvider.embed([query]);
  if (!queryEmbedding) return [];

  const queryTokens = tokenize(query);
  const docTokenSets = embeddable.map((document) => tokenize(`${document.title} ${document.body}`));
  const idf = computeIdf(docTokenSets);

  return embeddable
    .map((document, index) => {
      const vectorSimilarity = cosineSimilarity(queryEmbedding, document.embedding);
      const keywordScore = weightedKeywordOverlap(queryTokens, docTokenSets[index]!, idf);
      return {
        document,
        vectorSimilarity,
        keywordScore,
        combinedScore: vectorWeight * vectorSimilarity + keywordWeight * keywordScore,
      };
    })
    .sort((a, b) => b.combinedScore - a.combinedScore)
    .slice(0, topK);
}
