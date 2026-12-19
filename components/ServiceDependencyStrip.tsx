import type { ServiceDependency } from "@/lib/types";
import { buildDependencyChains } from "@/lib/investigation/rca-view";

interface ServiceDependencyStripProps {
  edges: readonly ServiceDependency[];
  affectedServices: string[];
  faultingServices?: string[];
}

function serviceChipClass(
  service: string,
  affected: Set<string>,
  faulting: Set<string>,
): string {
  if (faulting.has(service)) {
    return "border-red-500/60 bg-red-500/15 font-semibold text-red-100";
  }
  if (affected.has(service)) {
    return "border-amber-500/50 bg-amber-500/10 text-amber-100";
  }
  return "border-slate-700 bg-slate-900 text-slate-300";
}

export function ServiceDependencyStrip({
  edges,
  affectedServices,
  faultingServices = [],
}: ServiceDependencyStripProps) {
  const chains = buildDependencyChains(edges);
  if (chains.length === 0) return null;

  const affected = new Set(affectedServices);
  const faulting = new Set(faultingServices);
  const highlight = new Set([...affected, ...faulting]);
  const relevant = chains.filter((chain) => chain.some((service) => highlight.has(service)));
  const shown = relevant.length > 0 ? relevant : chains;

  return (
    <section className="rounded-lg border border-slate-800 bg-slate-900/20 px-4 py-3">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-xs font-semibold uppercase tracking-wide text-slate-400">
          Service dependency chain
        </h2>
        <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-400">
          <span className="flex items-center gap-1">
            <span className="inline-block h-2 w-2 rounded-full bg-red-400" /> Faulting
          </span>
          <span className="flex items-center gap-1">
            <span className="inline-block h-2 w-2 rounded-full bg-amber-400" /> Affected
          </span>
        </div>
      </div>
      <div className="flex flex-col gap-2">
        {shown.map((chain) => (
          <div key={chain.join(">")} className="flex flex-wrap items-center gap-1.5">
            {chain.map((service, index) => (
              <span key={`${service}-${index}`} className="flex items-center gap-1.5">
                {index > 0 ? <span aria-hidden className="text-slate-500">→</span> : null}
                <span
                  title={
                    faulting.has(service)
                      ? "Faulting service (top ranked root-cause service)"
                      : affected.has(service)
                        ? "Affected service"
                        : undefined
                  }
                  className={`rounded-md border px-2 py-0.5 font-mono text-xs ${serviceChipClass(service, affected, faulting)}`}
                >
                  {service}
                </span>
              </span>
            ))}
          </div>
        ))}
      </div>
    </section>
  );
}
