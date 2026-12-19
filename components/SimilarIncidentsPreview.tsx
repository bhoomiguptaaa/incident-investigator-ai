import Link from "next/link";
import type { SimilarIncident } from "@/lib/retrieval/similar-incidents";

export function SimilarIncidentsPreview({ similar }: { similar: SimilarIncident[] }) {
  if (similar.length === 0) {
    return <p className="text-xs text-slate-500">No similar historical incidents found.</p>;
  }
  return (
    <div className="flex flex-col gap-1.5">
      {similar.slice(0, 3).map(({ incident, similarity }) => (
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
      ))}
    </div>
  );
}
