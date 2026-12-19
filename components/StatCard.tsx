interface StatCardProps {
  label: string;
  value: string;
  hint?: string;
  /** Real numeric series for a compact mini sparkline (no fabricated deltas). */
  sparkline?: number[];
  sparklineLabel?: string;
  /** Concise real baseline label when no historical delta exists. */
  baseline?: string;
}

function sparklinePoints(values: number[]): string {
  if (values.length === 0) return "";
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min;
  const step = values.length > 1 ? 100 / (values.length - 1) : 0;
  return values
    .map((value, index) => {
      const x = index * step;
      const y = span === 0 ? 12 : 22 - ((value - min) / span) * 20;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
}

export function StatCard({
  label,
  value,
  hint,
  sparkline,
  sparklineLabel,
  baseline,
}: StatCardProps) {
  const hasSparkline = Boolean(sparkline && sparkline.length >= 2);
  return (
    <div className="rounded-lg border border-slate-800 bg-slate-900/40 p-4">
      <div className="text-xs uppercase tracking-wide text-slate-400">{label}</div>
      <div className="mt-1 text-2xl font-semibold text-slate-50">{value}</div>
      {hint ? <div className="mt-1 text-xs text-slate-500">{hint}</div> : null}
      {hasSparkline && sparkline ? (
        <svg
          role="img"
          aria-label={sparklineLabel ?? "Mini sparkline"}
          viewBox="0 0 100 24"
          preserveAspectRatio="none"
          className="mt-2 h-6 w-full text-sky-400"
        >
          <polyline
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            vectorEffect="non-scaling-stroke"
            points={sparklinePoints(sparkline)}
          />
        </svg>
      ) : null}
      {baseline ? <div className="mt-1 text-xs text-slate-500">{baseline}</div> : null}
    </div>
  );
}
