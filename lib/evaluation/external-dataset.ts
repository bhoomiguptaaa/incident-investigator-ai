import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import type { IncidentManifestFile } from "@/lib/dataset/load-incident-manifests";
import type { Incident, IncidentStatus, LogEvent, LogLevel, MetricEvent, Severity } from "@/lib/types";

export interface CsvParseResult {
  headers: string[];
  rows: Array<Record<string, string>>;
  errors: string[];
}

function normalizeHeader(header: string): string {
  return header
    .replace(/^\uFEFF/, "")
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
}

function splitCsvRecords(text: string): string[] {
  const records: string[] = [];
  let current = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i]!;
    if (inQuotes) {
      if (char === '"') {
        if (text[i + 1] === '"') {
          current += '""';
          i += 1;
        } else {
          current += '"';
          inQuotes = false;
        }
      } else {
        current += char;
      }
    } else if (char === '"') {
      current += '"';
      inQuotes = true;
    } else if (char === "\n") {
      records.push(current);
      current = "";
    } else if (char !== "\r") {
      current += char;
    }
  }
  if (current.length > 0) records.push(current);
  return records;
}

function splitCsvFields(record: string): string[] {
  const fields: string[] = [];
  let current = "";
  let inQuotes = false;
  for (let i = 0; i < record.length; i += 1) {
    const char = record[i]!;
    if (inQuotes) {
      if (char === '"') {
        if (record[i + 1] === '"') {
          current += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        current += char;
      }
    } else if (char === '"') {
      inQuotes = true;
    } else if (char === ",") {
      fields.push(current.trim());
      current = "";
    } else {
      current += char;
    }
  }
  fields.push(current.trim());
  return fields;
}

/** Parses CSV text. Malformed rows are reported in `errors` and skipped. */
export function parseCsv(text: string): CsvParseResult {
  const errors: string[] = [];
  const records = splitCsvRecords(text).filter((record) => record.trim().length > 0);
  if (records.length === 0) return { headers: [], rows: [], errors };
  const headers = splitCsvFields(records[0]!).map(normalizeHeader);
  const rows: Array<Record<string, string>> = [];

  for (let i = 1; i < records.length; i += 1) {
    const fields = splitCsvFields(records[i]!);
    if (fields.length !== headers.length) {
      errors.push(`Row ${i + 1}: expected ${headers.length} columns, got ${fields.length}`);
      continue;
    }
    const row: Record<string, string> = {};
    headers.forEach((header, index) => {
      row[header] = fields[index] ?? "";
    });
    rows.push(row);
  }

  return { headers, rows, errors };
}

const COLUMN_ALIASES: Record<string, string[]> = {
  timestamp: ["timestamp", "time", "ts", "datetime", "date", "@timestamp"],
  service: ["service", "service_name", "component", "cmdb_id", "node", "pod", "container", "host"],
  level: ["level", "severity", "log_level", "loglevel"],
  message: ["message", "template", "msg", "content", "log", "event", "text"],
  metric: ["metric", "metric_name", "name"],
  value: ["value", "val", "metric_value", "measurement"],
  count: ["count", "cnt"],
  fault: ["fault", "root_cause", "root_cause_truth", "rootcausetruth", "label", "cause"],
  expectedEvidence: ["expected_evidence", "expectedevidence", "evidence", "evidence_tags"],
};

function normalizeKey(key: string): string {
  return key.toLowerCase().replace(/[\s_-]+/g, "");
}

function getField(record: Record<string, unknown>, aliases: string[]): unknown {
  for (const alias of aliases) {
    if (record[alias] !== undefined && record[alias] !== null && record[alias] !== "") {
      return record[alias];
    }
  }
  const wanted = new Set(aliases.map(normalizeKey));
  for (const [key, value] of Object.entries(record)) {
    if (value !== undefined && value !== null && value !== "" && wanted.has(normalizeKey(key))) {
      return value;
    }
  }
  return undefined;
}

function asString(value: unknown): string | undefined {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return undefined;
}

function toIsoTimestamp(value: unknown): string | undefined {
  const raw = asString(value);
  if (!raw) return undefined;
  const parsed = Date.parse(raw);
  if (!Number.isFinite(parsed)) return undefined;
  return new Date(parsed).toISOString();
}

function normalizeLevel(value: unknown): LogLevel {
  const raw = (asString(value) ?? "info").toLowerCase();
  if (raw === "debug" || raw === "trace") return "debug";
  if (raw === "info" || raw === "information" || raw === "notice") return "info";
  if (raw === "warn" || raw === "warning") return "warn";
  if (raw === "error" || raw === "err") return "error";
  if (raw === "fatal" || raw === "critical" || raw === "crit") return "fatal";
  return "info";
}

function asPositiveCount(value: unknown): number {
  const parsed = typeof value === "number" ? value : Number(asString(value) ?? "1");
  if (!Number.isFinite(parsed) || parsed < 1) return 1;
  return Math.round(parsed);
}

const SEVERITIES: Severity[] = ["sev1", "sev2", "sev3", "sev4"];
const STATUSES: IncidentStatus[] = ["open", "investigating", "resolved"];

function toStringArray(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.map((item) => asString(item)).filter((item): item is string => item !== undefined);
  }
  if (typeof value === "string") {
    return value
      .split(/[|;,]/)
      .map((part) => part.trim())
      .filter((part) => part.length > 0);
  }
  return [];
}

function normalizeLogRow(
  incidentId: string,
  record: Record<string, unknown>,
  counter: { value: number },
  source: string,
  errors: string[],
): LogEvent | null {
  const timestamp = toIsoTimestamp(getField(record, COLUMN_ALIASES.timestamp!));
  if (!timestamp) {
    errors.push(`${source}: skipped log row with missing or invalid timestamp`);
    return null;
  }
  const service = asString(getField(record, COLUMN_ALIASES.service!));
  if (!service) {
    errors.push(`${source}: skipped log row with missing service`);
    return null;
  }
  const template = asString(getField(record, COLUMN_ALIASES.message!)) ?? asString(getField(record, COLUMN_ALIASES.fault!));
  if (!template) {
    errors.push(`${source}: skipped log row with missing message/template`);
    return null;
  }
  counter.value += 1;
  return {
    id: `${incidentId}-LOG-${counter.value}`,
    incidentId,
    timestamp,
    service,
    level: normalizeLevel(getField(record, COLUMN_ALIASES.level!)),
    template,
    count: asPositiveCount(getField(record, COLUMN_ALIASES.count!)),
  };
}

function normalizeMetricRow(
  incidentId: string,
  record: Record<string, unknown>,
  counter: { value: number },
  source: string,
  errors: string[],
): MetricEvent | null {
  const timestamp = toIsoTimestamp(getField(record, COLUMN_ALIASES.timestamp!));
  if (!timestamp) {
    errors.push(`${source}: skipped metric row with missing or invalid timestamp`);
    return null;
  }
  const service = asString(getField(record, COLUMN_ALIASES.service!));
  if (!service) {
    errors.push(`${source}: skipped metric row with missing service`);
    return null;
  }
  const metric = asString(getField(record, COLUMN_ALIASES.metric!));
  if (!metric) {
    errors.push(`${source}: skipped metric row with missing metric name`);
    return null;
  }
  const rawValue = getField(record, COLUMN_ALIASES.value!);
  const value = typeof rawValue === "number" ? rawValue : Number(asString(rawValue) ?? "");
  if (!Number.isFinite(value)) {
    errors.push(`${source}: skipped metric row with invalid value`);
    return null;
  }
  counter.value += 1;
  return {
    id: `${incidentId}-METRIC-${counter.value}`,
    incidentId,
    timestamp,
    service,
    metric,
    value,
  };
}

interface Metadata {
  incidentId?: string;
  fault?: string;
  rootService?: string;
  title?: string;
  severity?: Severity;
  status?: IncidentStatus;
  startedAt?: string;
  resolvedAt?: string | null;
  expectedEvidence?: string[];
  validActions?: string[];
  affectedServices?: string[];
}

function parseMetadata(raw: Record<string, unknown>): Metadata {
  const incidentObj =
    raw.incident && typeof raw.incident === "object" ? (raw.incident as Record<string, unknown>) : undefined;
  const manifestObj =
    raw.manifest && typeof raw.manifest === "object" ? (raw.manifest as Record<string, unknown>) : undefined;
  const sources = [raw, incidentObj, manifestObj].filter((entry): entry is Record<string, unknown> => !!entry);

  const first = (aliases: string[]): unknown => {
    for (const source of sources) {
      const value = getField(source, aliases);
      if (value !== undefined) return value;
    }
    return undefined;
  };

  const severityRaw = (asString(first(["severity"])) ?? "").toLowerCase();
  const statusRaw = (asString(first(["status"])) ?? "").toLowerCase();
  const resolvedRaw = first(["resolved_at", "resolvedat", "end_time"]);
  return {
    incidentId: asString(first(["incident_id", "incidentid", "id", "case_id"])) ?? asString(incidentObj?.id),
    fault: asString(first(COLUMN_ALIASES.fault!)),
    rootService: asString(first(["root_service", "root_service_truth", "rootservice"])),
    title: asString(first(["title"])),
    severity: SEVERITIES.includes(severityRaw as Severity) ? (severityRaw as Severity) : undefined,
    status: STATUSES.includes(statusRaw as IncidentStatus) ? (statusRaw as IncidentStatus) : undefined,
    startedAt: toIsoTimestamp(first(["started_at", "startedat", "start_time"])),
    resolvedAt: resolvedRaw === null ? null : toIsoTimestamp(resolvedRaw),
    expectedEvidence: toStringArray(first(COLUMN_ALIASES.expectedEvidence!)),
    validActions: toStringArray(first(["valid_actions", "validactions", "actions"])),
    affectedServices: toStringArray(first(["affected_services", "affectedservices"])),
  };
}

function mergeMetadata(base: Metadata, incoming: Metadata): Metadata {
  const merged: Metadata = { ...base };
  for (const key of Object.keys(incoming) as Array<keyof Metadata>) {
    const value = incoming[key];
    if (value === undefined) continue;
    if (Array.isArray(value) && value.length === 0) continue;
    (merged as Record<string, unknown>)[key] = value;
  }
  return merged;
}

function isMetadataOnlyJson(value: Record<string, unknown>): boolean {
  const eventKeys = ["logs", "logEvents", "metrics", "metricEvents", "events"];
  return !eventKeys.some((key) => Array.isArray(value[key]));
}

function extractEventsFromBundle(
  incidentId: string,
  bundle: Record<string, unknown>,
  counters: { log: { value: number }; metric: { value: number } },
  source: string,
  errors: string[],
): { logs: LogEvent[]; metrics: MetricEvent[] } {
  const logs: LogEvent[] = [];
  const metrics: MetricEvent[] = [];

  const logCandidates = [bundle.logs, bundle.logEvents, bundle.events].filter(Array.isArray).flat() as unknown[];
  const metricCandidates = [bundle.metrics, bundle.metricEvents].filter(Array.isArray).flat() as unknown[];

  for (const item of logCandidates) {
    if (!item || typeof item !== "object") {
      errors.push(`${source}: skipped non-object event`);
      continue;
    }
    const record = item as Record<string, unknown>;
    const hasMetricFields =
      getField(record, COLUMN_ALIASES.metric!) !== undefined && getField(record, COLUMN_ALIASES.value!) !== undefined;
    if (hasMetricFields && !getField(record, COLUMN_ALIASES.message!)) {
      const metric = normalizeMetricRow(incidentId, record, counters.metric, source, errors);
      if (metric) metrics.push(metric);
      continue;
    }
    const log = normalizeLogRow(incidentId, record, counters.log, source, errors);
    if (log) logs.push(log);
  }
  for (const item of metricCandidates) {
    if (!item || typeof item !== "object") {
      errors.push(`${source}: skipped non-object metric event`);
      continue;
    }
    const metric = normalizeMetricRow(incidentId, item as Record<string, unknown>, counters.metric, source, errors);
    if (metric) metrics.push(metric);
  }
  return { logs, metrics };
}

function buildManifest(params: {
  metadata: Metadata;
  folderName: string;
  source: string;
  logs: LogEvent[];
  metrics: MetricEvent[];
  errors: string[];
}): IncidentManifestFile | null {
  const { metadata, folderName, logs, metrics, errors, source } = params;
  const fault = metadata.fault;
  if (!fault) {
    errors.push(`${source}: skipped incident without a fault/root cause label`);
    return null;
  }
  if (logs.length === 0 && metrics.length === 0) {
    errors.push(`${source}: skipped incident with no valid events`);
    return null;
  }
  const incidentId = metadata.incidentId ?? folderName;
  logs.forEach((log, index) => {
    log.incidentId = incidentId;
    log.id = `${incidentId}-LOG-${index + 1}`;
  });
  metrics.forEach((metric, index) => {
    metric.incidentId = incidentId;
    metric.id = `${incidentId}-METRIC-${index + 1}`;
  });
  logs.sort((a, b) => a.timestamp.localeCompare(b.timestamp));
  metrics.sort((a, b) => a.timestamp.localeCompare(b.timestamp));

  const timestamps = [...logs, ...metrics].map((event) => event.timestamp).sort();
  const startedAt = metadata.startedAt ?? timestamps[0] ?? new Date("2026-01-01T00:00:00.000Z").toISOString();
  const lastTimestamp = timestamps[timestamps.length - 1] ?? startedAt;
  const status: IncidentStatus = metadata.status ?? "resolved";
  const resolvedAt = status === "resolved" ? (metadata.resolvedAt ?? lastTimestamp) : null;
  const affectedServices =
    metadata.affectedServices && metadata.affectedServices.length > 0
      ? metadata.affectedServices
      : [...new Set([...logs, ...metrics].map((event) => event.service))].sort();
  const rootService = metadata.rootService ?? affectedServices[0] ?? "unknown";

  const incident: Incident = {
    id: incidentId,
    title: metadata.title ?? `External incident ${incidentId}`,
    severity: metadata.severity ?? "sev3",
    status,
    startedAt,
    resolvedAt,
    rootCauseTruth: fault,
    affectedServices,
    ownerId: null,
  };

  return {
    incident,
    manifest: {
      incidentId,
      fault,
      rootService,
      affectedServices,
      expectedEvidence: metadata.expectedEvidence ?? [],
      validActions: metadata.validActions ?? [],
    },
    logEvents: logs,
    metricEvents: metrics,
  };
}

function listFilesRecursive(dir: string): string[] {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const files: string[] = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.name.startsWith(".")) continue;
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...listFilesRecursive(fullPath));
    } else if (entry.isFile() && /\.(json|csv)$/i.test(entry.name)) {
      files.push(fullPath);
    }
  }
  return files;
}

export interface ExternalDatasetLoadResult {
  manifests: IncidentManifestFile[];
  errors: string[];
}

/**
 * Loads RCAEval- or LogHub-style incident folders from `dir`.
 * Each incident folder may contain:
 * - `metadata.json` (fault/root cause label, incident metadata) plus `logs.csv` / `metrics.csv`
 * - a JSON bundle with metadata + `logs`/`metrics`/`events` arrays
 * - a full manifest JSON with `incident`, `manifest`, `logEvents`, `metricEvents`
 * Malformed CSV rows or invalid JSON events are skipped and reported in `errors`.
 */
export function loadExternalDataset(dir: string): ExternalDatasetLoadResult {
  const manifests: IncidentManifestFile[] = [];
  const errors: string[] = [];
  const counters = { log: { value: 0 }, metric: { value: 0 } };
  const filesByDir = new Map<string, string[]>();
  for (const file of listFilesRecursive(dir)) {
    const folder = path.dirname(file);
    const list = filesByDir.get(folder) ?? [];
    list.push(file);
    filesByDir.set(folder, list);
  }

  for (const [folder, files] of [...filesByDir.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const folderName = path.basename(folder);
    const relativeFolder = path.relative(dir, folder) || folderName;
    let metadata: Metadata = {};
    let addedFullManifest = false;
    const logs: LogEvent[] = [];
    const metrics: MetricEvent[] = [];

    for (const file of files.sort((a, b) => a.localeCompare(b))) {
      const source = path.relative(dir, file) || path.basename(file);
      if (file.toLowerCase().endsWith(".csv")) {
        const parsed = parseCsv(readFileSync(file, "utf-8"));
        for (const message of parsed.errors) errors.push(`${source}: ${message}`);
        const isLogFile = /log/i.test(path.basename(file));
        for (const row of parsed.rows) {
          const hasMetric =
            getField(row, COLUMN_ALIASES.metric!) !== undefined && getField(row, COLUMN_ALIASES.value!) !== undefined;
          if (hasMetric && !isLogFile) {
            const metric = normalizeMetricRow(folderName, row, counters.metric, source, errors);
            if (metric) metrics.push(metric);
          } else {
            const log = normalizeLogRow(folderName, row, counters.log, source, errors);
            if (log) logs.push(log);
          }
        }
        continue;
      }

      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(readFileSync(file, "utf-8"));
      } catch (error) {
        errors.push(`${source}: invalid JSON (${error instanceof Error ? error.message : String(error)})`);
        continue;
      }

      if (Array.isArray(parsedJson)) {
        const extracted = extractEventsFromBundle(folderName, { events: parsedJson }, counters, source, errors);
        logs.push(...extracted.logs);
        metrics.push(...extracted.metrics);
        continue;
      }

      if (!parsedJson || typeof parsedJson !== "object") {
        errors.push(`${source}: skipped non-object JSON payload`);
        continue;
      }

      const record = parsedJson as Record<string, unknown>;
      if (
        record.incident &&
        typeof record.incident === "object" &&
        Array.isArray(record.logEvents) &&
        Array.isArray(record.metricEvents)
      ) {
        manifests.push(record as unknown as IncidentManifestFile);
        addedFullManifest = true;
        continue;
      }

      metadata = mergeMetadata(metadata, parseMetadata(record));
      if (!isMetadataOnlyJson(record)) {
        const extracted = extractEventsFromBundle(folderName, record, counters, source, errors);
        logs.push(...extracted.logs);
        metrics.push(...extracted.metrics);
      }
    }

    if (logs.length === 0 && metrics.length === 0) {
      if (addedFullManifest) continue;
      if (metadata.fault) {
        errors.push(`${relativeFolder}: skipped incident with no valid events`);
      }
      continue;
    }

    const built = buildManifest({
      metadata,
      folderName,
      source: relativeFolder,
      logs,
      metrics,
      errors,
    });
    if (built) manifests.push(built);
  }

  return { manifests, errors };
}
