# Observability

This app is a production-incident investigator, so it eats its own dogfood
on basic observability: `lib/observability/request-log.ts`'s `withRequestLog`
wraps four API routes and emits one structured JSON log line per request.

## Log line shape

```json
{
  "routeName": "incidents.investigate",
  "method": "POST",
  "status": 200,
  "durationMs": 842,
  "timestamp": "2026-08-21T18:00:00.000Z"
}
```

Deliberately routing/timing metadata only. It never logs request or response
bodies, headers, or query params -- this app's routes carry potentially
sensitive log/metric evidence text pulled from the incident dataset, so the
logger must never echo any of it.

## Wrapped routes

- `incidents.list` -- `GET /api/incidents`
- `incidents.similar` -- `GET /api/incidents/:id/similar`
- `incidents.investigate` -- `POST /api/incidents/:id/investigate`
- `incidents.investigate.stream` -- `POST /api/incidents/:id/investigate/stream` (NDJSON progress stream)
- `incidents.upload` -- `POST /api/incidents/upload`
- `webhooks.alert` -- `POST /api/webhooks/alert`
- `feedback.create` -- `POST /api/feedback`

## Investigation metrics & dashboard

Every investigation records one `InvestigationMetric` row: incident id, model
name, resolved model version, latency, prompt/completion/thinking/total
tokens, estimated USD cost, status, and error text. Metrics go to the
`investigation_metrics` table when Supabase is configured
(`supabase/migrations/0004_observability.sql`), and fall back to the in-memory
repository otherwise.

The `/observability` page reads these metrics and shows total investigations,
success/failure rate, P50/P95 latency, average tokens, total and
per-investigation estimated cost, and the recent investigation log rows.

## Progressive investigation stream

The stream endpoint emits newline-delimited JSON events in order:

1. `telemetry` -- incident summary, counts, and anomaly windows
2. `context` -- retrieved documents, similar incidents, and topology ranking
3. `hypotheses` -- ranked root-cause hypotheses and evidence citations
4. `final` -- the persisted report (or `error` with a friendly message)

The existing JSON endpoint stays unchanged for callers that do not stream.

## Scope

This writes to `console.log` only -- there is no external log aggregation
service wired up, matching this project's zero-external-accounts posture. A
real deployment would pipe these lines to a log drain (Vercel's own, Datadog,
etc.), which is out of scope here.
