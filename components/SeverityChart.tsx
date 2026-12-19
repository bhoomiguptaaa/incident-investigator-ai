"use client";

import { Bar, BarChart, CartesianGrid, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import {
  TOOLTIP_CONTENT_STYLE,
  TOOLTIP_ITEM_STYLE,
  TOOLTIP_LABEL_STYLE,
  TOOLTIP_WRAPPER_STYLE,
} from "@/components/chartTheme";

const COLORS: Record<string, string> = {
  sev1: "#f87171",
  sev2: "#fb923c",
  sev3: "#fbbf24",
  sev4: "#94a3b8",
};

export interface SeverityChartDatum {
  severity: string;
  count: number;
}

export function SeverityChart({ data }: { data: SeverityChartDatum[] }) {
  return (
    <ResponsiveContainer width="100%" height={220}>
      <BarChart data={data} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
        <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" vertical={false} />
        <XAxis dataKey="severity" stroke="#94a3b8" tickLine={false} axisLine={{ stroke: "#334155" }} />
        <YAxis width={40} stroke="#94a3b8" tickLine={false} axisLine={{ stroke: "#334155" }} allowDecimals={false} />
        <Tooltip
          cursor={{ fill: "#1e293b80" }}
          contentStyle={TOOLTIP_CONTENT_STYLE}
          labelStyle={TOOLTIP_LABEL_STYLE}
          itemStyle={TOOLTIP_ITEM_STYLE}
          wrapperStyle={TOOLTIP_WRAPPER_STYLE}
        />
        <Bar dataKey="count" radius={[4, 4, 0, 0]}>
          {data.map((entry) => (
            <Cell key={entry.severity} fill={COLORS[entry.severity] ?? "#94a3b8"} />
          ))}
        </Bar>
      </BarChart>
    </ResponsiveContainer>
  );
}
