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

// Overall budget for investigation + persistence, comfortably below the 60s
// Vercel limit so the stream can emit an error event instead of a timeout.
const INVESTIGATION_STREAM_DEADLINE_MS = 40_000;
const STREAM_KEEPALIVE_INTERVAL_MS = 5_000;

function withDeadline<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`Investigation timed out after ${ms}ms (overall deadline)`)),
      ms,
    );
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

function classifyStreamError(
  error: unknown,
  phase: "investigation" | "persist",
): { code: "rate_limit" | "upstream" | "timeout" | "storage" | "unknown"; message: string } {
  const raw = error instanceof Error ? error.message : String(error);
  if (isUpstreamQuotaError(raw) || /\b429\b|quota|rate.?limit/i.test(raw)) {
    return {
      code: "rate_limit",
      message: "The AI provider is temporarily rate-limited or out of quota. Please try again in a minute.",
    };
  }
  if (/timed? ?out|abort/i.test(raw) || (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError"))) {
    return {
      code: "timeout",
      message: "The investigation timed out before completion. Please try again in a minute.",
    };
  }
  if (phase === "persist") {
    return {
      code: "storage",
      message: "The investigation finished but its results could not be saved. Please try again.",
    };
  }
  if (/\b5\d\d\b|upstream|gemini|network|fetch failed|ECONN|ETIMEDOUT/i.test(raw)) {
    return {
      code: "upstream",
      message: "Investigation failed due to an upstream provider error. Please try again in a minute.",
    };
  }
  return {
    code: "unknown",
    message: "Investigation failed unexpectedly. Please try again; check the server logs if it continues.",
  };
}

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
    const modelNameForFailure = llmProvider.model ?? llmProvider.name;
    const encoder = new TextEncoder();

    let closed = false;
    let keepaliveTimer: ReturnType<typeof setInterval> | undefined;
    const stopKeepalive = () => {
      if (keepaliveTimer !== undefined) {
        clearInterval(keepaliveTimer);
        keepaliveTimer = undefined;
      }
    };

    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        const send = (event: InvestigationStreamEvent) => {
          if (closed) return;
          try {
            controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
          } catch (sendError) {
            closed = true;
            stopKeepalive();
            console.error(`Failed to enqueue stream event for ${incident.id}:`, sendError);
          }
        };

        const onRequestAbort = () => {
          closed = true;
          stopKeepalive();
        };
        request.signal?.addEventListener("abort", onRequestAbort, { once: true });

        keepaliveTimer = setInterval(() => {
          send({
            type: "keepalive",
            incidentId: incident.id,
            timestamp: new Date().toISOString(),
          });
        }, STREAM_KEEPALIVE_INTERVAL_MS);

        let phase: "investigation" | "persist" = "investigation";
        try {
          const result = await withDeadline(
            runInvestigation({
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
            }),
            INVESTIGATION_STREAM_DEADLINE_MS,
          );

          phase = "persist";
          const report = await withDeadline(
            persistInvestigationResult(repository, result),
            10_000,
          );
          await saveInvestigationMetricSafely(
            repository,
            buildSuccessMetric({ incidentId: incident.id, modelName: llmProvider.model ?? llmProvider.name ?? modelNameForFailure, result }),
          );
          if (llmProvider.fallbackReason) {
            console.warn(`Investigation ${incident.id}: ${llmProvider.fallbackReason}`);
          }
          send({ type: "final", incidentId: incident.id, report });
        } catch (error) {
          const rawMessage = error instanceof Error ? error.message : String(error);
          console.error(`Investigation stream failed for ${incident.id} during ${phase}:`, rawMessage);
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
          try {
            await saveInvestigationMetricSafely(
              repository,
              buildFailureMetric({
                incidentId: incident.id,
                modelName: llmProvider.model ?? llmProvider.name ?? modelNameForFailure,
                latencyMs: Date.now() - startedAt,
                error: rawMessage,
              }),
            );
          } catch (metricError) {
            console.error("Failed to record failed investigation metric:", metricError);
          }
          const classified = classifyStreamError(error, phase);
          send({
            type: "error",
            incidentId: incident.id,
            code: classified.code,
            error: classified.message,
          });
        } finally {
          stopKeepalive();
          request.signal?.removeEventListener("abort", onRequestAbort);
          if (!closed) {
            closed = true;
            try {
              controller.close();
            } catch (closeError) {
              console.error(`Failed to close stream for ${incident.id}:`, closeError);
            }
          }
        }
      },
      cancel() {
        closed = true;
        stopKeepalive();
      },
    });

    return new NextResponse(stream, {
      status: 200,
      headers: {
        "Content-Type": "application/x-ndjson; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        "X-Accel-Buffering": "no",
        "X-Content-Type-Options": "nosniff",
      },
    });
  },
);
