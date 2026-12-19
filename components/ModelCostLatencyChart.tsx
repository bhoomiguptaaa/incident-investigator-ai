"use client";

import {
  Bar,
  CartesianGrid,
  ComposedChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  TOOLTIP_CONTENT_STYLE,
  TOOLTIP_ITEM_STYLE,
  TOOLTIP_LABEL_STYLE,
  TOOLTIP_WRAPPER_STYLE,
} from "@/components/chartTheme";
import type { ModelComparisonRow } from "@/lib/evaluation/insights";

export function ModelCostLatencyChart({ data }: { data: ModelComparisonRow[] }) {
  return (
    <>
      <ResponsiveContainer width="100%" height={260}>
      <ComposedChart data={data} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
        <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" vertical={false} />
        <XAxis dataKey="label" stroke="#94a3b8" tickLine={false} axisLine={{ stroke: "#334155" }} />
        <YAxis
          yAxisId="latency"
          width={76}
          stroke="#94a3b8"
          tickLine={false}
          axisLine={{ stroke: "#334155" }}
          tickFormatter={(value: number) => `${Math.round(value)}ms`}
        />
        <YAxis
          yAxisId="cost"
          orientation="right"
          width={86}
          stroke="#94a3b8"
          tickLine={false}
          axisLine={{ stroke: "#334155" }}
          tickFormatter={(value: number) => `$${value.toFixed(5)}`}
        />
        <Tooltip
          formatter={(value, name) =>
            name === "Latency P50 (ms)"
              ? `${Math.round(Number(value))} ms`
              : `$${Number(value).toFixed(5)}`
          }
          contentStyle={TOOLTIP_CONTENT_STYLE}
          labelStyle={TOOLTIP_LABEL_STYLE}
          itemStyle={TOOLTIP_ITEM_STYLE}
          wrapperStyle={TOOLTIP_WRAPPER_STYLE}
        />
        <Bar
          yAxisId="latency"
          dataKey="latencyP50Ms"
          name="Latency P50 (ms)"
          fill="#38bdf8"
          radius={[4, 4, 0, 0]}
        />
        <Bar
          yAxisId="cost"
          dataKey="estimatedCostPerInvestigationUsd"
          name="Cost / investigation (USD)"
          fill="#a78bfa"
          radius={[4, 4, 0, 0]}
        />
      </ComposedChart>
      </ResponsiveContainer>
      <div className="mt-1 flex flex-wrap items-center justify-center gap-4 text-xs text-slate-300">
        <span className="flex items-center gap-1.5">
          <span aria-hidden className="inline-block h-2.5 w-2.5 rounded-sm bg-sky-400" />
          Latency P50 (ms)
        </span>
        <span className="flex items-center gap-1.5">
          <span aria-hidden className="inline-block h-2.5 w-2.5 rounded-sm bg-violet-400" />
          Cost / investigation (USD)
        </span>
      </div>
    </>
  );
}
