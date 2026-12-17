import type { MetricPoint, MetricSeries } from "@/lib/telemetry/types";
import { asArray, asRecord, parseJsonInput, readNumber, readString } from "@/lib/telemetry/parse-utils";

/** A Prometheus sample is `[epochSeconds, "value"]`. */
function parseSample(pair: unknown): MetricPoint | null {
  if (!Array.isArray(pair) || pair.length < 2) return null;

  const timestamp = readNumber(pair[0]);
  // "NaN", "+Inf", and "-Inf" arrive as strings; readNumber() rejects them
  // because they are not finite, so non-representable samples are skipped.
  const value = readNumber(pair[1]);
  if (timestamp === undefined || value === undefined) return null;

  const date = new Date(Math.round(timestamp * 1000));
  if (Number.isNaN(date.getTime())) return null;

  return { timestamp: date.toISOString(), value };
}

function pickService(labels: Record<string, string>): string {
  const candidate =
    labels["service"] ??
    labels["service_name"] ??
    labels["job"] ??
    labels["app"] ??
    labels["instance"];
  // Scrape targets commonly carry a port ("checkout-service:8080"). Keep the
  // internal service name, not the exporter address, so records line up with
  // lib/types Service ids.
  return candidate?.replace(/:\d+$/, "") ?? "unknown";
}

/**
 * Converts a Prometheus instant (`resultType: "vector"`) or range
 * (`resultType: "matrix"`) query response into internal metric series.
 * The metric name comes from the `__name__` label; the owning service comes
 * from the `service`/`service_name`/`job`/`app`/`instance` label.
 */
export function parsePrometheusQueryResponse(input: unknown): MetricSeries[] {
  const payload = asRecord(parseJsonInput(input));
  const data = asRecord(payload?.["data"]);
  if (!data) return [];

  const resultType = readString(data["resultType"]) ?? "vector";
  const series: MetricSeries[] = [];

  for (const itemValue of asArray(data["result"])) {
    const item = asRecord(itemValue);
    if (!item) continue;

    const metric = asRecord(item["metric"]) ?? {};
    const name = readString(metric["__name__"]);
    if (!name) continue;

    const labels: Record<string, string> = {};
    for (const [key, rawValue] of Object.entries(metric)) {
      if (key === "__name__") continue;
      const text = readString(rawValue);
      if (text !== undefined) labels[key] = text;
    }

    const rawSamples = resultType === "matrix" || Array.isArray(item["values"]) ? asArray(item["values"]) : [item["value"]];
    const points = rawSamples
      .map(parseSample)
      .filter((point): point is MetricPoint => point !== null)
      .sort((a, b) => a.timestamp.localeCompare(b.timestamp));

    if (points.length === 0) continue;

    series.push({ name, service: pickService(labels), labels, points });
  }

  return series;
}
