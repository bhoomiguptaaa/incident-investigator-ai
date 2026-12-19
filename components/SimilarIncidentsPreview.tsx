import Link from "next/link";
import { isDemoMode } from "@/lib/config/demo-mode";
import type { SimilarIncident } from "@/lib/retrieval/similar-incidents";

export function SimilarIncidentsPreview({
  similar,
  mockEmbeddings,
}: {
  similar: SimilarIncident[];
  mockEmbeddings?: boolean;
}) {
  const showMockTag = mockEmbeddings ?? isDemoMode();
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-400">
          Similar historical incidents
        </h3>
        {showMockTag ? (
          <span
            title="Similarity scores come from the deterministic mock embedding provider, not live Gemini embeddings."
            className="rounded-full border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-[10px] font-medium text-amber-200"
          >
            mock embeddings
          </span>
        ) : null}
      </div>
      {similar.length === 0 ? (
        <p className="text-xs text-slate-500">No similar historical incidents found.</p>
      ) : (
        similar.slice(0, 3).map(({ incident, similarity }) => (
          <Link
            key={incident.id}
            href={`/incidents/${incident.id}`}
            className="flex flex-col gap-1 rounded-md border border-slate-800 bg-slate-950/40 px-3 py-2 text-xs transition-colors hover:border-sky-500/50 hover:bg-slate-900/60 sm:flex-row sm:items-center sm:justify-between"
          >
            <div className="min-w-0">
              <div className="truncate font-medium text-slate-100">{incident.title}</div>
              <div className="truncate text-slate-400">
                Root cause: {incident.rootCauseTruth ?? "No known ground truth"}
              </div>
            </div>
            <span className="shrink-0 font-mono text-sky-300">
              {(similarity * 100).toFixed(1)}% match
            </span>
          </Link>
        ))
      )}
    </div>
  );
}
