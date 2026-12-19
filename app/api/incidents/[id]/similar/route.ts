import { NextResponse } from "next/server";
import { getRepository } from "@/lib/db/index";
import { getAuthProviderForRequest } from "@/lib/auth/request-context";
import { getEmbeddingProvider } from "@/lib/gemini/index";
import { consumeRateLimit, getRateLimiter, rateLimitResponseHeaders } from "@/lib/security/rate-limit";
import { incidentIdSchema } from "@/lib/security/validation";
import { buildHistoricalSummary } from "@/lib/investigation/historical-summary";
import { findSimilarIncidents } from "@/lib/retrieval/similar-incidents";
import { withRequestLog } from "@/lib/observability/request-log";

export const dynamic = "force-dynamic";

const TOP_K = 5;

export const GET = withRequestLog("incidents.similar", async (request: Request, context: { params: Promise<{ id: string }> }) => {
  const { id } = await context.params;
  const parsedId = incidentIdSchema.safeParse(id);
  if (!parsedId.success) {
    return NextResponse.json({ error: "Invalid incident id" }, { status: 400 });
  }

  const clientKey = request.headers.get("x-forwarded-for") ?? "unknown";
  const rateLimitResult = await consumeRateLimit(getRateLimiter(), `similar:${clientKey}`);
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

  const allIncidents = await repository.listIncidents(ownerId);
  const candidates = allIncidents.map((other) => ({ incident: other, summary: buildHistoricalSummary(other) }));

  const similar = await findSimilarIncidents(
    buildHistoricalSummary(incident),
    incident.id,
    candidates,
    getEmbeddingProvider(),
    TOP_K,
  );

  return NextResponse.json({
    similar: similar.map((entry) => ({ incident: entry.incident, similarity: entry.similarity })),
  });
});
