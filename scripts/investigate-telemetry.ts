/**
 * Runs the investigation pipeline on a telemetry export file (for example a
 * normalized `data/fault-telemetry/<incidentId>.json` file, or raw
 * OTel/Prometheus/Loki payloads) and prints ranked root causes, cross-service
 * dependency edges, and cited evidence.
 *
 * Uses the mock LLM/embedding providers when GEMINI_API_KEY is unset, and
 * Gemini when it is set.
 *
 * Run with: npm run investigate:telemetry -- data/fault-telemetry/<incidentId>.json
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { loadIncidentManifests } from "@/lib/dataset/load-incident-manifests";
import { loadRunbookFiles } from "@/lib/documents/load-runbook-files";
import { getEmbeddingProvider, getLLMProvider } from "@/lib/gemini/index";
import type { EmbeddingProvider, LLMProvider } from "@/lib/gemini/types";
import { buildHistoricalSummary } from "@/lib/investigation/historical-summary";
import { runInvestigation, type InvestigationResult } from "@/lib/investigation/pipeline";
import { toIncidentTelemetry, type IncidentTelemetryBundle, type ToIncidentOptions } from "@/lib/telemetry/to-incident";
import { SEVERITIES, type DocumentRecord, type Severity } from "@/lib/types";

export interface InvestigateTelemetryArgs {
  filePath: string;
  incidentId?: string;
  title?: string;
  severity?: Severity;
  json: boolean;
}

function readFlag(argv: string[], name: string): string | undefined {
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === name) return argv[i + 1];
    if (arg.startsWith(`${name}=`)) return arg.slice(name.length + 1);
  }
  return undefined;
}

export function parseInvestigateTelemetryArgs(argv: string[] = process.argv.slice(2)): InvestigateTelemetryArgs {
  const flagsWithValues = new Set(["--file", "--incident", "--title", "--severity"]);
  let positional: string | undefined;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg.startsWith("-")) {
      if (flagsWithValues.has(arg)) i += 1;
      continue;
    }
    if (positional === undefined) positional = arg;
  }

  const filePathRaw = readFlag(argv, "--file") ?? positional;
  if (!filePathRaw || filePathRaw.trim().length === 0) {
    throw new Error(
      "Missing telemetry file path. Usage: npm run investigate:telemetry -- <telemetry.json>",
    );
  }

  const rawSeverity = readFlag(argv, "--severity");
  let severity: Severity | undefined;
  if (rawSeverity !== undefined) {
    if (!(SEVERITIES as readonly string[]).includes(rawSeverity)) {
      throw new Error(`Unknown --severity "${rawSeverity}". Valid values: ${SEVERITIES.join(", ")}`);
    }
    severity = rawSeverity as Severity;
  }

  const incidentId = readFlag(argv, "--incident");
  const title = readFlag(argv, "--title");
  return {
    filePath: path.resolve(filePathRaw),
    ...(incidentId ? { incidentId } : {}),
    ...(title ? { title } : {}),
    ...(severity ? { severity } : {}),
    json: argv.includes("--json"),
  };
}

export function loadTelemetryInput(filePath: string): unknown {
  let text: string;
  try {
    text = readFileSync(filePath, "utf8");
  } catch (error) {
    throw new Error(
      `Cannot read telemetry file ${filePath}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new Error(`Telemetry file ${filePath} is not valid JSON.`);
  }
}

async function loadEmbeddedRunbooks(embeddingProvider: EmbeddingProvider): Promise<DocumentRecord[]> {
  const files = loadRunbookFiles();
  const vectors = await embeddingProvider.embed(files.map((file) => `${file.title} ${file.body}`));
  return files.map((file, index) => ({ ...file, embedding: vectors[index] ?? null }));
}

export interface TelemetryInvestigationRun {
  bundle: IncidentTelemetryBundle;
  result: InvestigationResult;
}

export async function investigateTelemetryBundle(
  bundle: IncidentTelemetryBundle,
  providers?: { llmProvider?: LLMProvider; embeddingProvider?: EmbeddingProvider },
): Promise<TelemetryInvestigationRun> {
  const llmProvider = providers?.llmProvider ?? getLLMProvider();
  const embeddingProvider = providers?.embeddingProvider ?? getEmbeddingProvider();
  const documents = await loadEmbeddedRunbooks(embeddingProvider);
  const historicalIncidents = loadIncidentManifests()
    .filter((manifest) => manifest.incident.id !== bundle.incident.id)
    .map((manifest) => ({
      incident: manifest.incident,
      summary: buildHistoricalSummary(manifest.incident),
    }));

  const result = await runInvestigation({
    incident: bundle.incident,
    logEvents: bundle.logEvents,
    metricEvents: bundle.metricEvents,
    documents,
    historicalIncidents,
    llmProvider,
    embeddingProvider,
    dependencies: bundle.dependencies,
  });

  return { bundle, result };
}

export async function investigateTelemetryFile(
  filePath: string,
  options: ToIncidentOptions = {},
  providers?: { llmProvider?: LLMProvider; embeddingProvider?: EmbeddingProvider },
): Promise<TelemetryInvestigationRun> {
  const input = loadTelemetryInput(filePath);
  const bundle = toIncidentTelemetry(input, options);
  return investigateTelemetryBundle(bundle, providers);
}

export interface TelemetryInvestigationReportInput {
  bundle: IncidentTelemetryBundle;
  result: InvestigationResult;
}

export function formatTelemetryInvestigationReport({ bundle, result }: TelemetryInvestigationReportInput): string {
  const lines: string[] = [];
  lines.push(`Incident: ${bundle.incident.id} — ${bundle.incident.title}`);
  lines.push(
    `Model: ${result.analysisRun.model} | affected services: ${
      bundle.incident.affectedServices.join(", ") || "unknown"
    } | logs: ${bundle.logEvents.length} | metrics: ${bundle.metricEvents.length}`,
  );
  lines.push("");
  lines.push("Ranked root causes:");
  const predictions = [...result.predictions].sort((a, b) => a.rank - b.rank);
  if (predictions.length === 0) {
    lines.push("  (none)");
  }
  for (const prediction of predictions) {
    lines.push(`  ${prediction.rank}. ${prediction.rootCause} (confidence ${prediction.confidence.toFixed(3)})`);
  }

  lines.push("");
  lines.push("Dependency edges:");
  if (bundle.dependencies.length === 0) {
    lines.push("  (none)");
  }
  for (const edge of bundle.dependencies) {
    lines.push(
      `  ${edge.sourceService} -> ${edge.targetService} (calls=${edge.callCount}, errors=${edge.errorCount})`,
    );
  }

  const catalogById = new Map(result.evidenceCatalog.map((item) => [item.id, item]));
  const catalogBySourceKey = new Map(
    result.evidenceCatalog.map((item) => [`${item.sourceType}:${item.sourceId}`, item]),
  );

  lines.push("");
  lines.push("Cited evidence:");
  if (predictions.length === 0) {
    lines.push("  (none)");
  }
  for (const prediction of predictions) {
    lines.push(`  ${prediction.rank}. ${prediction.rootCause}:`);
    const diagnostic = result.candidateDiagnostics.find((candidate) => candidate.rootCause === prediction.rootCause);
    const citedIds = diagnostic
      ? [...diagnostic.supportingEvidenceIds, ...diagnostic.contradictingEvidenceIds]
      : [];
    const citedItems = citedIds
      .map((catalogId) => catalogById.get(catalogId))
      .filter((item): item is NonNullable<typeof item> => item !== undefined);
    const recorded = result.evidence.filter((item) => item.predictionId === prediction.id);

    if (citedItems.length === 0 && recorded.length === 0) {
      lines.push("    (none)");
      continue;
    }
    for (const evidence of recorded) {
      const item = catalogBySourceKey.get(`${evidence.sourceType}:${evidence.sourceId}`);
      lines.push(
        `    [${evidence.supportType}] ${evidence.sourceType} ${evidence.sourceId}: ${item?.summary ?? evidence.sourceId}`,
      );
    }
    if (recorded.length === 0) {
      for (const item of citedItems) {
        lines.push(`    [supporting] ${item.sourceType} ${item.sourceId}: ${item.summary}`);
      }
    }
  }

  return lines.join("\n");
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  if (argv.includes("--help") || argv.includes("-h")) {
    console.log(`Usage: npm run investigate:telemetry -- <telemetry.json> [options]

Options:
  --file <path>        Telemetry JSON file (or pass it as the first argument)
  --incident <id>      Override the incident id
  --title <text>       Override the incident title
  --severity <sev1-4>  Override the incident severity
  --json               Print the full investigation result as JSON

Uses the mock provider when GEMINI_API_KEY is unset, or Gemini when set.`);
    return;
  }

  const args = parseInvestigateTelemetryArgs(argv);
  const options: ToIncidentOptions = {
    ...(args.incidentId ? { incidentId: args.incidentId } : {}),
    ...(args.title ? { title: args.title } : {}),
    ...(args.severity ? { severity: args.severity } : {}),
  };
  const run = await investigateTelemetryFile(args.filePath, options);
  if (args.json) {
    console.log(JSON.stringify({ incident: run.bundle.incident, dependencies: run.bundle.dependencies, ...run.result }, null, 2));
    return;
  }
  console.log(formatTelemetryInvestigationReport(run));
}

if (process.argv[1] === import.meta.filename) {
  main().catch((error: unknown) => {
    console.error("[investigate-telemetry] failed:", error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
