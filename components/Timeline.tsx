"use client";

import { useMemo, useState } from "react";
import {
  CartesianGrid,
  Line,
  LineChart,
  ReferenceLine,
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
import { formatUtcDateTime } from "@/lib/format/date";
import type { TimelineEntry } from "@/lib/investigation/timeline";
import {
  ALL_TIMELINE_LEVEL_BUCKETS,
  buildTimelineChartData,
  entryMatchesEvidence,
  filterTimelineEntries,
  formatRelativeTimestamp,
  groupTimelineEntries,
  selectTimelineMetricSeries,
  timelineBaseTimestamp,
  timelineLevelBucket,
  timelineMetricUnit,
  type TimelineEvidenceHighlight,
  type TimelineGroup,
  type TimelineLevelBucket,
} from "@/lib/investigation/timeline-explorer";
import { useIncidentEvidence } from "@/components/IncidentEvidenceContext";

const PAGE_SIZE = 50;

const BUCKET_STYLES: Record<
  TimelineLevelBucket,
  { border: string; badge: string; label: string }
> = {
  INFO: {
    border: "border-l-slate-500/60",
    badge: "border-slate-600 bg-slate-800 text-slate-300",
    label: "text-slate-400",
  },
  WARN: {
    border: "border-l-amber-400",
    badge: "border-amber-500/50 bg-amber-500/15 text-amber-200",
    label: "text-amber-300",
  },
  ERROR: {
    border: "border-l-red-500",
    badge: "border-red-500/50 bg-red-500/15 text-red-200",
    label: "text-red-300",
  },
  METRIC: {
    border: "border-l-purple-400",
    badge: "border-purple-500/50 bg-purple-500/15 text-purple-200",
    label: "text-purple-300",
  },
};

function levelLabel(entry: TimelineEntry): string {
  return entry.kind === "metric" ? "METRIC" : entry.level.toUpperCase();
}

function formatNumber(value: number | undefined): string {
  if (typeof value !== "number") return "—";
  return Number.isInteger(value) ? String(value) : value.toFixed(2);
}

function formatAxisNumber(value: number): string {
  if (Math.abs(value) >= 1000) return `${(value / 1000).toFixed(1)}k`;
  return Math.round(value * 100) / 100 === value ? String(value) : value.toFixed(1);
}

function CitedBadge() {
  return (
    <span className="shrink-0 rounded-full border border-sky-400/60 bg-sky-500/20 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-sky-200">
      Cited
    </span>
  );
}

function TimelineRow({
  entry,
  baseTimestamp,
  cited,
}: {
  entry: TimelineEntry;
  baseTimestamp: string;
  cited: boolean;
}) {
  const bucket = timelineLevelBucket(entry);
  const style = BUCKET_STYLES[bucket];
  return (
    <li
      data-cited={cited ? "true" : undefined}
      className={`flex items-start gap-3 rounded-md border border-slate-800/70 border-l-4 ${style.border} px-3 py-2 text-sm ${
        cited ? "bg-sky-500/10 ring-2 ring-sky-400/70" : "bg-slate-900/30"
      }`}
    >
      <span
        title={formatUtcDateTime(entry.timestamp)}
        className="mt-0.5 shrink-0 font-mono text-xs tabular-nums text-slate-400"
      >
        {formatRelativeTimestamp(entry.timestamp, baseTimestamp)}
      </span>
      <span className="shrink-0 rounded bg-slate-800 px-1.5 py-0.5 text-xs font-medium text-slate-300">
        {entry.service}
      </span>
      <span
        className={`shrink-0 rounded border px-1.5 py-0.5 text-[10px] font-semibold uppercase ${style.badge}`}
      >
        {levelLabel(entry)}
      </span>
      {entry.kind === "log" ? (
        <span className="min-w-0 flex-1">
          <span className="text-slate-200">{entry.template}</span>
          {entry.count > 1 ? (
            <span className="ml-2 text-xs text-slate-400">×{entry.count}</span>
          ) : null}
        </span>
      ) : (
        <span className="min-w-0 flex-1">
          <span className="text-slate-200">{entry.metric}</span>
          <span className="ml-2 font-mono text-slate-300">= {entry.value}</span>
        </span>
      )}
      {cited ? <CitedBadge /> : null}
    </li>
  );
}

function TimelineGroupRow({
  group,
  baseTimestamp,
  baseIsoTimestamp,
  cited,
  expanded,
  onToggle,
  highlight,
}: {
  group: TimelineGroup;
  baseTimestamp: string;
  baseIsoTimestamp: string;
  cited: boolean;
  expanded: boolean;
  onToggle: () => void;
  highlight: TimelineEvidenceHighlight | null;
}) {
  if (group.count === 1) {
    const entry = group.entries[0]!;
    return (
      <TimelineRow
        entry={entry}
        baseTimestamp={baseIsoTimestamp}
        cited={entryMatchesEvidence(entry, highlight)}
      />
    );
  }

  const style = BUCKET_STYLES[group.bucket];
  const span = `${formatRelativeTimestamp(group.startTimestamp, baseTimestamp)} – ${formatRelativeTimestamp(group.endTimestamp, baseTimestamp)}`;
  const metricDetail =
    group.kind === "metric"
      ? `min ${formatNumber(group.minValue)} · max ${formatNumber(group.maxValue)} · latest ${formatNumber(group.latestValue)}`
      : null;

  return (
    <>
      <li
        data-cited={cited ? "true" : undefined}
        className={`flex items-start gap-3 rounded-md border border-slate-800/70 border-l-4 ${style.border} px-3 py-2 text-sm ${
          cited ? "bg-sky-500/10 ring-2 ring-sky-400/70" : "bg-slate-900/30"
        }`}
      >
        <span
          title={formatUtcDateTime(group.startTimestamp)}
          className="mt-0.5 shrink-0 font-mono text-xs tabular-nums text-slate-400"
        >
          {formatRelativeTimestamp(group.startTimestamp, baseTimestamp)}
        </span>
        <span className="shrink-0 rounded bg-slate-800 px-1.5 py-0.5 text-xs font-medium text-slate-300">
          {group.service}
        </span>
        <span
          className={`shrink-0 rounded border px-1.5 py-0.5 text-[10px] font-semibold uppercase ${style.badge}`}
        >
          {group.level ? group.level.toUpperCase() : "METRIC"}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-slate-200">{group.label}</span>
            <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-xs tabular-nums text-slate-200">
              ×{group.count}
            </span>
          </div>
          <div className="mt-0.5 text-xs text-slate-400">
            {span}
            {metricDetail ? ` · ${metricDetail}` : null}
          </div>
        </div>
        {cited ? <CitedBadge /> : null}
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={expanded}
          aria-label={`${expanded ? "Collapse" : "Expand"} ${group.count} repeated rows for ${group.label}`}
          className="shrink-0 rounded border border-slate-700 px-2 py-0.5 text-xs text-slate-300 transition-colors hover:border-sky-500/50 hover:text-sky-200"
        >
          {expanded ? "Collapse" : "Expand"}
        </button>
      </li>
      {expanded
        ? group.entries.map((entry) => (
            <TimelineRow
              key={entry.id}
              entry={entry}
              baseTimestamp={baseIsoTimestamp}
              cited={entryMatchesEvidence(entry, highlight)}
            />
          ))
        : null}
    </>
  );
}

function MetricOverlayChart({
  entries,
  baseTimestamp,
  preferredServices,
}: {
  entries: TimelineEntry[];
  baseTimestamp: string;
  preferredServices?: readonly string[];
}) {
  const series = useMemo(
    () => selectTimelineMetricSeries(entries, 2, preferredServices ?? []),
    [entries, preferredServices],
  );
  const chartData = useMemo(
    () => buildTimelineChartData(entries, series),
    [entries, series],
  );

  if (series.length === 0 || chartData.points.length === 0) return null;

  return (
    <div className="rounded-lg border border-slate-800 bg-slate-900/20 p-3">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div className="text-xs font-semibold uppercase tracking-wide text-slate-400">
          Metric overlay
        </div>
        <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-400">
          {series.map((item) => (
            <span key={item.key} className="flex items-center gap-1">
              <span
                className="inline-block h-2 w-2 rounded-full"
                style={{ background: item.color }}
              />
              {item.service} · {item.metric}
            </span>
          ))}
          <span className="flex items-center gap-1">
            <span className="inline-block h-0.5 w-3 bg-amber-400" /> WARN
          </span>
          <span className="flex items-center gap-1">
            <span className="inline-block h-0.5 w-3 bg-red-500" /> ERROR
          </span>
        </div>
      </div>
      <ResponsiveContainer width="100%" height={220}>
        <LineChart data={chartData.points} margin={{ top: 8, right: 8, left: 4, bottom: 0 }}>
          <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" vertical={false} />
          <XAxis
            dataKey="timestamp"
            stroke="#94a3b8"
            tickLine={false}
            axisLine={{ stroke: "#334155" }}
            minTickGap={48}
            tickFormatter={(value) => formatRelativeTimestamp(String(value), baseTimestamp)}
          />
          <YAxis
            yAxisId="left"
            width={72}
            stroke="#94a3b8"
            tickLine={false}
            axisLine={{ stroke: "#334155" }}
            tickFormatter={(value: number) => formatAxisNumber(value)}
            label={{
              value: timelineMetricUnit(series[0]?.metric ?? "") || "value",
              angle: -90,
              position: "insideLeft",
              fill: "#94a3b8",
              fontSize: 10,
            }}
          />
          {series.length > 1 ? (
            <YAxis
              yAxisId="right"
              orientation="right"
              width={72}
              stroke="#94a3b8"
              tickLine={false}
              axisLine={{ stroke: "#334155" }}
              tickFormatter={(value: number) => formatAxisNumber(value)}
              label={{
                value: timelineMetricUnit(series[1]?.metric ?? "") || "value",
                angle: 90,
                position: "insideRight",
                fill: "#94a3b8",
                fontSize: 10,
              }}
            />
          ) : null}
          <Tooltip
            labelFormatter={(label) => formatUtcDateTime(String(label))}
            formatter={(value, name) => [
              value === null || value === undefined ? "—" : String(value),
              String(name ?? ""),
            ]}
            contentStyle={TOOLTIP_CONTENT_STYLE}
            labelStyle={TOOLTIP_LABEL_STYLE}
            itemStyle={TOOLTIP_ITEM_STYLE}
            wrapperStyle={TOOLTIP_WRAPPER_STYLE}
          />
          {chartData.warnTimestamps.slice(0, 20).map((timestamp) => (
            <ReferenceLine
              key={`warn-${timestamp}`}
              x={timestamp}
              yAxisId="left"
              stroke="#f59e0b"
              strokeDasharray="3 3"
            />
          ))}
          {chartData.errorTimestamps.slice(0, 20).map((timestamp) => (
            <ReferenceLine
              key={`error-${timestamp}`}
              x={timestamp}
              yAxisId="left"
              stroke="#ef4444"
              strokeWidth={1.5}
            />
          ))}
          {series.map((item, index) => (
            <Line
              key={item.key}
              yAxisId={index === 1 ? "right" : "left"}
              type="monotone"
              dataKey={item.key}
              name={`${item.service} · ${item.metric}`}
              stroke={item.color}
              strokeWidth={2}
              dot={false}
              connectNulls
              isAnimationActive={false}
            />
          ))}
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}

export function Timeline({
  entries,
  highlight,
  preferredServices,
}: {
  entries: TimelineEntry[];
  highlight?: TimelineEvidenceHighlight | null;
  /** Faulting/affected services to prefer in the metric overlay. */
  preferredServices?: readonly string[];
}) {
  const sharedEvidence = useIncidentEvidence();
  const activeHighlight = highlight ?? sharedEvidence?.expanded ?? null;

  const [serviceFilter, setServiceFilter] = useState<string>("all");
  const [selectedLevels, setSelectedLevels] = useState<TimelineLevelBucket[]>([
    ...ALL_TIMELINE_LEVEL_BUCKETS,
  ]);
  const [anomaliesOnly, setAnomaliesOnly] = useState(true);
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(() => new Set());

  const services = useMemo(
    () => [...new Set(entries.map((entry) => entry.service))].sort(),
    [entries],
  );
  const baseTimestamp = useMemo(() => timelineBaseTimestamp(entries), [entries]);

  if (entries.length === 0) {
    return <p className="text-sm text-slate-400">No log or metric events recorded for this incident.</p>;
  }

  const baseIso = baseTimestamp ?? entries[0]!.timestamp;
  const filtered = filterTimelineEntries(entries, {
    service: serviceFilter,
    levels: selectedLevels,
    anomaliesOnly,
  });
  const groups = groupTimelineEntries(filtered);
  const visibleGroups = groups.slice(0, visibleCount);
  const remaining = groups.length - visibleGroups.length;
  const citedGroups = visibleGroups.filter((group) =>
    group.entries.some((entry) => entryMatchesEvidence(entry, activeHighlight)),
  ).length;

  function updateService(value: string): void {
    setServiceFilter(value);
    setVisibleCount(PAGE_SIZE);
  }

  function toggleLevel(bucket: TimelineLevelBucket): void {
    setSelectedLevels((previous) =>
      previous.includes(bucket)
        ? previous.filter((item) => item !== bucket)
        : [...previous, bucket],
    );
    setVisibleCount(PAGE_SIZE);
  }

  function toggleGroup(id: string): void {
    setExpandedGroups((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  return (
    <div className="flex flex-col gap-4">
      <MetricOverlayChart entries={entries} baseTimestamp={baseIso} preferredServices={preferredServices} />

      <div className="flex flex-col gap-3 rounded-lg border border-slate-800 bg-slate-900/20 p-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-semibold uppercase tracking-wide text-slate-400">Service</span>
          <button
            type="button"
            onClick={() => updateService("all")}
            aria-pressed={serviceFilter === "all"}
            className={`rounded-full border px-2.5 py-0.5 text-xs transition-colors ${
              serviceFilter === "all"
                ? "border-sky-500/60 bg-sky-500/15 text-sky-200"
                : "border-slate-700 bg-slate-900 text-slate-400 hover:text-slate-200"
            }`}
          >
            All
          </button>
          {services.map((service) => (
            <button
              key={service}
              type="button"
              onClick={() => updateService(service)}
              aria-pressed={serviceFilter === service}
              className={`rounded-full border px-2.5 py-0.5 text-xs transition-colors ${
                serviceFilter === service
                  ? "border-sky-500/60 bg-sky-500/15 text-sky-200"
                  : "border-slate-700 bg-slate-900 text-slate-400 hover:text-slate-200"
              }`}
            >
              {service}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-semibold uppercase tracking-wide text-slate-400">Level</span>
          {ALL_TIMELINE_LEVEL_BUCKETS.map((bucket) => {
            const active = selectedLevels.includes(bucket);
            const style = BUCKET_STYLES[bucket];
            return (
              <button
                key={bucket}
                type="button"
                onClick={() => toggleLevel(bucket)}
                aria-pressed={active}
                className={`rounded-full border px-2.5 py-0.5 text-xs font-semibold transition-colors ${
                  active ? style.badge : "border-slate-700 bg-slate-900 text-slate-500 hover:text-slate-300"
                }`}
              >
                {bucket}
              </button>
            );
          })}
          <label className="ml-1 flex cursor-pointer items-center gap-1.5 text-xs text-slate-300">
            <input
              type="checkbox"
              checked={anomaliesOnly}
              onChange={(event) => {
                setAnomaliesOnly(event.target.checked);
                setVisibleCount(PAGE_SIZE);
              }}
              className="h-3.5 w-3.5 cursor-pointer accent-sky-500"
            />
            Anomalies / warnings only
          </label>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
          <span>
            Showing {Math.min(visibleCount, groups.length)} of {groups.length} groups ({filtered.length} events)
            {activeHighlight && activeHighlight.evidenceKeys.length > 0 ? (
              <span className="ml-2 text-sky-300">
                · {citedGroups} cited group{citedGroups === 1 ? "" : "s"} in view
              </span>
            ) : null}
          </span>
          {anomaliesOnly ? <span>INFO + routine metrics hidden</span> : null}
        </div>

        {groups.length === 0 ? (
          <p className="py-4 text-center text-sm text-slate-400">No events match these filters.</p>
        ) : (
          <ul className="flex max-h-[32rem] flex-col gap-2 overflow-y-auto pr-1">
            {visibleGroups.map((group) => {
              const cited = group.entries.some((entry)  =>
                entryMatchesEvidence(entry, activeHighlight),
              );
              return (
                <TimelineGroupRow
                  key={group.id}
                  group={group}
                  baseTimestamp={baseIso}
                  baseIsoTimestamp={baseIso}
                  cited={cited}
                  expanded={expandedGroups.has(group.id)}
                  onToggle={() => toggleGroup(group.id)}
                  highlight={activeHighlight}
                />
              );
            })}
          </ul>
        )}

        {remaining > 0 ? (
          <div className="flex items-center justify-center gap-3 pt-1">
            <span className="text-xs text-slate-500">{remaining} more groups</span>
            <button
              type="button"
              onClick={() => setVisibleCount((count) => count + PAGE_SIZE)}
              className="rounded-md border border-sky-500/50 bg-sky-500/10 px-3 py-1 text-xs font-semibold text-sky-200 transition-colors hover:bg-sky-500/20"
            >
              Show {PAGE_SIZE} more
            </button>
          </div>
        ) : null}
      </div>
    </div>
  );
}
