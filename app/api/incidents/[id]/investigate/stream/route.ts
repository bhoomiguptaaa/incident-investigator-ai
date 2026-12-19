import { NextResponse } from "next/server";
import { getRepository } from "@/lib/db/index";
import { getAuthProviderForRequest } from "@/lib/auth/request-context";
import { getEmbeddingProvider, getLLMProvider } from "@/lib/gemini/index";
import { FAULT_SLUGS } from "@/simulator/fault-injection/index";
import { consumeRateLimit, getRateLimiter, rateLimitResponseHeaders } from "@/lib/security/rate-limit";
import { incidentIdSchema } from "@/lib/security/validation";
import { runInvestigation } from "@/lib/investigation/pipeline";
import { persistInvestigationResult } from "@/lib/investigation/persist-result";
import { buildHistoricalSummary } from "@/lib/investigation/historical-summary";
import type { InvestigationStreamEvent } from "@/lib/investigation/stream-events";
import {
  buildFailureMetric,
  buildSuccessMetric,
  saveInvestigationMetricSafely,
} from "@/lib/observability/investigation-metrics";
import { withRequestLog } from "@/lib/observability/request-log";
import { isUpstreamQuotaError } from "@/lib/investigation/quota";

// Route reads the live database on every request; never statically prerender it.
export const dynamic = "force-dynamic";
// Allow the streamed LLM investigation to finish on Vercel serverless functions.
export const maxDuration = 60;

/**
 * NDJSON progressive investigation stream.
 * Events: telemetry -> context -> hypotheses -> final (or error).
 * Existing JSON callers keep using POST /api/incidents/:id/investigate.
 */
export const POST = withRequestLog(
  "incidents.investigate.stream",
  async (request: Request, context: { params: Promise<{ id: string }> }) => {
    const startedAt = Date.now();
    const { id } = await context.params;
    const parsedId = incidentIdSchema.safeParse(id);
    if (!parsedId.success) {
      return NextResponse.json({ error: "Invalid incident id" }, { status: 400 });
    }

    const clientKey = request.headers.get("x-forwarded-for") ?? "unknown";
    const rateLimitResult = await consumeRateLimit(getRateLimiter(), `investigate:${clientKey}`);
    if (!rateLimitResult.allowed) {
      return NextResponse.json(
        { error: "Rate limit exceeded. Try again shortly." },
        { status: 429, headers: rateLimitResponseHeaders(rateLimitResult) },
      );
    }

    const { provider } = getAuthProviderForRequest(request);
    const user = await provider.getUser();
    const ownerId = user?.id ?? null;

    const repository = getRepository();
    const incident = await repository.getIncident(parsedId.data, ownerId);
    if (!incident) {
      return NextResponse.json({ error: "Incident not found" }, { status: 404 });
    }

    const [logEvents, metricEvents, documents, allIncidents] = await Promise.all([
      repository.listLogEvents(incident.id),
      repository.listMetricEvents(incident.id),
      repository.listDocuments(),
      repository.listIncidents(ownerId),
    ]);

    const historicalIncidents = allIncidents
      .filter((other) => other.id !== incident.id)
      .map((other) => ({ incident: other, summary: buildHistoricalSummary(other) }));

    const llmProvider = getLLMProvider();
    const modelName = llmProvider.model ?? llmProvider.name;
    const encoder = new TextEncoder();

    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        const send = (event: InvestigationStreamEvent) => {
          controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
        };

        try {
          const result = await runInvestigation({
            incident,
            logEvents,
            metricEvents,
            documents,
            historicalIncidents,
            llmProvider,
            embeddingProvider: getEmbeddingProvider(),
            validRootCauses: incident.ownerId === null ? [...FAULT_SLUGS] : undefined,
            onEvent: (event) => {
              send(event);
            },
          });

          const report = await persistInvestigationResult(repository, result);
          await saveInvestigationMetricSafely(
            repository,
            buildSuccessMetric({ incidentId: incident.id, modelName, result }),
          );
          send({ type: "final", incidentId: incident.id, report });
        } catch (error) {
          const message = error instanceof Error ? error.message : "Investigation failed";
          console.error(`Investigation stream failed for ${incident.id}:`, message);
          try {
            await repository.saveAnalysisRun({
              id: globalThis.crypto.randomUUID(),
              incidentId: incident.id,
              model: llmProvider.name,
              promptVersion: "v1",
              latencyMs: 0,
              status: "failed",
              createdAt: new Date().toISOString(),
            });
          } catch (persistError) {
            console.error("Failed to save failed analysis run:", persistError);
          }
          await saveInvestigationMetricSafely(
            repository,
            buildFailureMetric({
              incidentId: incident.id,
              modelName,
              latencyMs: Date.now() - startedAt,
              error: message,
            }),
          );
          const quota = isUpstreamQuotaError(message);
          send({
            type: "error",
            incidentId: incident.id,
            code: quota ? "rate_limit" : "upstream",
            error: quota
              ? "The AI provider is temporarily rate-limited or out of quota. Please try again in a minute."
              : "Investigation failed due to an upstream provider error.",
          });
        } finally {
          controller.close();
        }
      },
    });

    return new NextResponse(stream, {
      status: 200,
      headers: {
        "Content-Type": "application/x-ndjson; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        "X-Accel-Buffering": "no",
      },
    });
  },
);
