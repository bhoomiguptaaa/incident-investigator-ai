import { NextResponse } from "next/server";
import { getRepository } from "@/lib/db/index";
import { getEmbeddingProvider, getLLMProvider } from "@/lib/gemini/index";
import { runInvestigation } from "@/lib/investigation/pipeline";
import { buildHistoricalSummary } from "@/lib/investigation/historical-summary";
import { alertWebhookPayloadSchema } from "@/lib/security/validation";
import { consumeRateLimit, getRateLimiter, rateLimitResponseHeaders } from "@/lib/security/rate-limit";
import { verifyAlertWebhookSecret } from "@/lib/security/webhook-auth";
import { isUpstreamQuotaError } from "@/lib/investigation/quota";
import {
  buildFailureMetric,
  buildSuccessMetric,
  saveInvestigationMetricSafely,
} from "@/lib/observability/investigation-metrics";
import { withRequestLog } from "@/lib/observability/request-log";
import type { Incident, LogEvent, LogLevel } from "@/lib/types";

// Reads and writes the live database; never statically prerender it.
export const dynamic = "force-dynamic";
// Allow the webhook-triggered investigation to finish on Vercel serverless.
export const maxDuration = 60;

const MAX_BODY_BYTES = 64_000;

function logLevelForSeverity(severity: Incident["severity"]): LogLevel {
  if (severity === "sev1" || severity === "sev2") return "error";
  if (severity === "sev3") return "warn";
  return "info";
}

export const POST = withRequestLog("webhooks.alert", async (request: Request) => {
  const startedAt = Date.now();

  if (!verifyAlertWebhookSecret(request.headers)) {
    return NextResponse.json({ error: "Invalid webhook secret" }, { status: 401 });
  }

  const clientKey = request.headers.get("x-forwarded-for") ?? "unknown";
  const rateLimitResult = await consumeRateLimit(getRateLimiter(), `webhook:${clientKey}`);
  if (!rateLimitResult.allowed) {
    return NextResponse.json(
      { error: "Rate limit exceeded. Try again shortly." },
      { status: 429, headers: rateLimitResponseHeaders(rateLimitResult) },
    );
  }

  const rawBody = await request.text();
  if (rawBody.length > MAX_BODY_BYTES) {
    return NextResponse.json({ error: "Request body too large" }, { status: 413 });
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawBody);
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed = alertWebhookPayloadSchema.safeParse(parsedJson);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid alert payload", issues: parsed.error.issues.map((issue) => issue.message) },
      { status: 400 },
    );
  }

  const alert = parsed.data;
  const timestamp = alert.timestamp ?? new Date().toISOString();
  const incidentId = `ALERT-${globalThis.crypto.randomUUID().slice(0, 8)}`;
  const description = alert.description?.trim() || alert.title;

  const incident: Incident = {
    id: incidentId,
    title: alert.title,
    severity: alert.severity,
    status: "open",
    startedAt: timestamp,
    resolvedAt: null,
    rootCauseTruth: null,
    affectedServices: [alert.service],
    ownerId: null,
  };
  const logEvents: LogEvent[] = [
    {
      id: globalThis.crypto.randomUUID(),
      incidentId,
      timestamp,
      service: alert.service,
      level: logLevelForSeverity(alert.severity),
      template: description,
      count: 1,
    },
  ];

  const repository = getRepository();
  const [documents, allIncidents] = await Promise.all([
    repository.listDocuments(),
    repository.listIncidents(null),
  ]);
  const historicalIncidents = allIncidents.map((other) => ({
    incident: other,
    summary: buildHistoricalSummary(other),
  }));

  const llmProvider = getLLMProvider();
  const modelName = llmProvider.model ?? llmProvider.name;

  try {
    const result = await runInvestigation({
      incident,
      logEvents,
      metricEvents: [],
      documents,
      historicalIncidents,
      llmProvider,
      embeddingProvider: getEmbeddingProvider(),
    });

    await saveInvestigationMetricSafely(
      repository,
      buildSuccessMetric({ incidentId, modelName, result }),
    );

    const topPrediction = result.predictions[0];
    const catalogByKey = new Map<string, (typeof result.evidenceCatalog)[number]>(
      result.evidenceCatalog.map((item) => [`${item.sourceType}:${item.sourceId}`, item]),
    );
    const citations = topPrediction
      ? result.evidence
          .filter((item) => item.predictionId === topPrediction.id)
          .map((item) => {
            const catalogItem = catalogByKey.get(`${item.sourceType}:${item.sourceId}`);
            return {
              sourceType: item.sourceType,
              sourceId: item.sourceId,
              supportType: item.supportType,
              summary: catalogItem?.summary ?? "(evidence detail unavailable)",
            };
          })
      : [];

    return NextResponse.json({
      incidentId,
      rootCause: topPrediction?.rootCause ?? "unknown",
      confidence: topPrediction?.confidence ?? 0,
      evidence: citations,
      analysisRun: {
        id: result.analysisRun.id,
        model: result.analysisRun.model,
        resolvedModelVersions: result.resolvedModelVersions,
        latencyMs: result.analysisRun.latencyMs,
      },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Investigation failed";
    console.error(`Alert webhook investigation failed for ${incidentId}:`, message);
    await saveInvestigationMetricSafely(
      repository,
      buildFailureMetric({
        incidentId,
        modelName,
        latencyMs: Date.now() - startedAt,
        error: message,
      }),
    );
    if (isUpstreamQuotaError(message)) {
      return NextResponse.json(
        { error: "The AI provider is temporarily rate-limited or out of quota. Please try again in a minute." },
        { status: 429 },
      );
    }
    return NextResponse.json({ error: "Investigation failed due to an upstream provider error." }, { status: 502 });
  }
});
