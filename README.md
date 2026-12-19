# AI Production Incident Investigator

Evidence-grounded root-cause investigation for simulated and ingested microservice incidents — combining OpenTelemetry, Prometheus, and Loki telemetry parsing, robust z-score anomaly pre-filtering, directed service topology weighting, pgvector hybrid retrieval, and citation-validated Gemini RCA with deterministic mock fallback.

**Live Demo:** https://incident-investigator-ai-mu.vercel.app

[![CI](https://github.com/bhoomiguptaaa/incident-investigator-ai/actions/workflows/ci.yml/badge.svg)](https://github.com/bhoomiguptaaa/incident-investigator-ai/actions/workflows/ci.yml)
[![Docker & Schema Check](https://github.com/bhoomiguptaaa/incident-investigator-ai/actions/workflows/docker-check.yml/badge.svg)](https://github.com/bhoomiguptaaa/incident-investigator-ai/actions/workflows/docker-check.yml)
[![Next.js 16.3.5](https://img.shields.io/badge/Next.js-16.3.5-000000?logo=nextdotjs&logoColor=white)](package.json)
[![TypeScript 6.0.3](https://img.shields.io/badge/TypeScript-6.0.3-3178C6?logo=typescript&logoColor=white)](package.json)
[![Vitest 99 files | 549 tests passing](https://img.shields.io/badge/Vitest-99%20files%20%7C%20549%20tests%20passing-6E9F18?logo=vitest&logoColor=white)](package.json)

---

## Screenshots

### Incident Investigation & Cited Timeline (`INC-01-0001`)

Dependency strip highlighting the upstream faulting service (`postgres`, red) vs. cascade callers (`checkout-service`, `payment-service`, amber), ranked root-cause prediction with verified `SUPPORTS` log citations, P1–P3 recommended actions, metric overlay chart, and `CITED` timeline highlighting.

![Incident detail view showing service dependency strip, ranked root causes, evidence citations, and timeline](docs/assets/incident-detail.png)

### Runtime Observability (`/observability`)

Live investigation telemetry across `/api/incidents/:id/investigate`, `/stream`, and `/api/webhooks/alert` — total runs, success/failure rate, P50/P95 latency, token usage, estimated USD cost, the simulated mock-provider notice when running without live Gemini tokens, and recent investigation logs.

![Observability view showing KPI summary cards, mock-provider banner, and recent investigation logs](docs/assets/observability.png)

---

## Architecture

Every root-cause candidate must cite `LOG-*`, `METRIC-*`, `DOC-*`, or `INC-*` IDs from a bounded evidence catalog (`lib/investigation/evidence-catalog.ts`). Hallucinated citations outside the catalog are dropped (`lib/investigation/evidence-validation.ts`), an independent verifier pass checks cited evidence, and final ranking blends evidence coverage (`0.35`), retrieval similarity (`0.30`), historical match (`0.20`), verifier support (`0.15`), contradiction penalties (up to `-0.30`), and upstream topology support (`0.15` blend in `lib/scoring/ranking-score.ts`) rather than trusting raw LLM self-reported confidence.

```mermaid
flowchart LR
    Ingest["Telemetry Ingestion\nOTel / Prometheus / Loki parsers\nfault:inject CLI, JSONL Upload"] --> PreFilter["Pre-filtering & Topology\nZ-score metric anomalies (|z| >= 3)\nDirected service dependency graph"]
    Webhook["POST /api/webhooks/alert\nZod + Bearer secret + 60s max"] --> Pipeline
    PreFilter --> Retrieval["Hybrid Retrieval (pgvector / Memory)\n0.7 vector + 0.3 IDF keyword runbooks\nSimilar historical incidents"]
    Ingest --> Pipeline["Investigation Pipeline\nCapped catalog (40 logs / 40 metrics)"]
    Retrieval --> Pipeline
    Pipeline --> Gemini["Gemini RCA & Verifier\nCitation check + heuristic score blend\nNon-demo: 12s attempt / 38s deadline\nDEMO_MODE: 10s / 12s (0 timeout retries)"]
    Gemini -- "DEMO_MODE=true transient fault\n(429 / 5xx / timeout / network)" --> Breaker["Per-Instance Circuit Breaker\n120s cooldown -> Mock fallback"]
    Gemini --> Persist["Persist Run & Metrics\nanalysis_runs + investigation_metrics"]
    Breaker --> Persist
    Persist --> Stream["NDJSON Stream & Client\n5s keepalive heartbeats (40s server cap)\nInvestigatePanel 45s client abort"]
    Persist --> Obs["/observability & Structured Logs\nKPIs, latency, tokens, cost, recent logs"]
```

### Resilience, Streaming & Ingestion Components

- **Telemetry ingestion**:
  - [`lib/telemetry/otel-parser.ts`](lib/telemetry/otel-parser.ts), [`lib/telemetry/prometheus-parser.ts`](lib/telemetry/prometheus-parser.ts), and [`lib/telemetry/loki-parser.ts`](lib/telemetry/loki-parser.ts) normalize OTLP spans/service edges, Prometheus matrix/vector samples, and Loki log streams.
  - Authenticated users can upload custom JSONL logs (required) and metrics (optional, 2 MB max per file, strict `Z`-suffixed UTC ISO timestamps) via `/incidents/upload` (`POST /api/incidents/upload`).
  - `POST /api/webhooks/alert` ([`app/api/webhooks/alert/route.ts`](app/api/webhooks/alert/route.ts), `maxDuration = 60`) accepts webhook alerts (validated with Zod + optional `ALERT_WEBHOOK_SECRET`), runs the investigation pipeline, records an `investigation_metrics` row, and returns ranked root cause and citations.
- **Anomaly pre-filtering & topology weighting**:
  - [`lib/investigation/anomaly-detector.ts`](lib/investigation/anomaly-detector.ts) compares each `(service, metric)` series (`MIN_ANOMALY_SERIES_POINTS = 4`) against an early baseline window (`BASELINE_WINDOW_MAX = 3`) using robust z-score (`ANOMALY_Z_SCORE_THRESHOLD = 3`).
  - [`lib/investigation/topology.ts`](lib/investigation/topology.ts) builds the directed dependency graph (`source_service -> target_service`, falling back to the 6-service static simulator map when telemetry edges are absent) and discounts downstream cascade callers (`CASCADE_DISCOUNT = 0.3`) so upstream faulting dependencies rank above callers reporting downstream timeouts/5xxs.
- **Timeouts, retries, circuit breaker & streaming**:
  - **Non-demo Gemini calls** ([`lib/gemini/gemini-provider.ts`](lib/gemini/gemini-provider.ts)): `12s` per-attempt timeout (`timeoutMs: 12_000`), `maxRetries: 2` (`maxTimeoutRetries: 1`), and `38s` overall call deadline (`overallDeadlineMs: 38_000`). Rate-limit/transient status retries are capped by `maxServerRetryDelayMs: 10_000` and short-circuit immediately on permanent zero quota (`limit: 0`).
  - **`DEMO_MODE=true` fast failover** ([`lib/gemini/index.ts`](lib/gemini/index.ts)): `DEMO_GEMINI_RETRY_OPTIONS` tightens calls to a `10s` per-attempt timeout, `0` timeout retries (`maxTimeoutRetries: 0`), and a `12s` overall deadline. On `429`, `5xx`, timeout, or network error, `withTransientFallback` trips a **120-second (`120_000ms`) per-instance cooldown circuit breaker** so subsequent pipeline stages reuse the deterministic mock provider immediately instead of waiting again.
  - **Progressive NDJSON stream** ([`app/api/incidents/[id]/investigate/stream/route.ts`](app/api/incidents/%5Bid%5D/investigate/stream/route.ts), `maxDuration = 60`): enforces a `40s` server investigation deadline (`INVESTIGATION_STREAM_DEADLINE_MS`), emits `5s` `keepalive` heartbeats (`STREAM_KEEPALIVE_INTERVAL_MS`), streams `telemetry` -> `context` -> `hypotheses` -> `final` (or `error`), and closes the controller cleanly in `finally`.
  - **Client timeout guard** ([`components/InvestigatePanel.tsx`](components/InvestigatePanel.tsx)): applies a `45s` client `AbortController` timeout (`INVESTIGATION_CLIENT_TIMEOUT_MS`), never falls back to a second `POST /api/incidents/:id/investigate` call on timeout or stream error, and only uses the JSON endpoint when no readable response stream body exists.
- **Observability** ([`OBSERVABILITY.md`](OBSERVABILITY.md)): `/observability` displays `investigation_metrics` stored in Supabase ([`supabase/migrations/0004_observability.sql`](supabase/migrations/0004_observability.sql)) or memory, while [`lib/observability/request-log.ts`](lib/observability/request-log.ts) emits structured metadata-only JSON logs (`routeName`, `method`, `status`, `durationMs`, `timestamp`) without payload bodies.

---

## Benchmarks & Datasets

### Dataset Scope Clarification

| Dataset / Artifact | Size & Split | Purpose | Provider / Caveat |
| --- | --- | --- | --- |
| **Demo seed** (`npm run seed:demo`, `DEMO_MODE=true`) | **5** incidents (`INC-01-0001`, `INC-02-0046`, `INC-01-0072`, `INC-01-0055`, `INC-02-0028`) | Public UI demo with 2 active + 3 resolved scenarios & pre-run reports | Deterministic mock vectors/predictions; never calls Gemini during seeding |
| **Main evaluation** ([`data/evaluation-report.json`](data/evaluation-report.json)) | **56** synthetic incidents (`32` dev / `8` val / **`16` held-out test**) across 8 fault types | Live Gemini API vs. heuristic evaluation & Ablations A–D | Measured on `n=16` held-out synthetic cases; see [`EVALUATION.md`](EVALUATION.md) & [`FAILURE_ANALYSIS.md`](FAILURE_ANALYSIS.md) |
| **Multi-seed mock harness** ([`data/evaluation-report-mock-216.json`](data/evaluation-report-mock-216.json)) | **216** synthetic incidents (3 seeds: `128` dev / `40` val / **`48` held-out test**) | Multi-seed pipeline & Ablation A–E mechanics baseline | Deterministic `mock` LLM & `mock` embeddings (`$0.00`) — **not** Gemini quality |
| **External sample fixture** ([`data/external/sample/`](data/external/sample/README.md)) | **2** format examples (`pool-exhaustion-incident/`, `redis-outage-incident/`) | CSV/JSON schema fixture for `lib/evaluation/external-dataset.ts` | Format test fixture only — **not** a real RCAEval/LogHub accuracy benchmark |

### 1. Real Gemini API Benchmark (`n=16` Held-Out Test Split, `gemini-embedding-001`)

Committed in [`data/evaluation-report.json`](data/evaluation-report.json) and detailed in [`EVALUATION.md`](EVALUATION.md) and [`FAILURE_ANALYSIS.md`](FAILURE_ANALYSIS.md). Free-tier API calls cost `$0` out of pocket; estimated per-investigation USD costs below apply standard paid-tier rates from [`lib/gemini/pricing.ts`](lib/gemini/pricing.ts) to measured `usageMetadata` tokens:

| Model / Baseline | Top-1 Acc. | Top-3 Acc. | Tie Rate | Evidence Recall@5 | Cited Recall | Unsupported Rate | P50 / P95 Latency | 429/5xx Retries (Wait) | Failure Rate | Avg Tokens / Inv | Reported Est. Cost / Inv |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `gemini-2.5-flash` *(resolved: `gemini-3.5-flash-lite`)* | **100.0%** | **100.0%** | 0.0% | **100.0%** | **100.0%** | 0.0% | 8,121ms / 77,911ms | 9 (`162,995ms` / `163s`) | **0.0%** | 18,559 (`18,191` in / `368` out) | **$0.00295*** |
| `gemini-3.1-flash-lite` *(primary ablation arm)* | 56.3% | 75.0% | 0.0% | 75.0% | 60.4% | 0.0% | 6,143ms / 59,668ms | 2 (`82,000ms` / `82s`) | 25.0% | 17,867 (`17,443` in / `425` out) | $0.00500 |
| `heuristic-baseline` *(per-service errors/anomalies + topology)* | 25.0% | 87.5% | 37.5% | 62.5% | 45.8% | 0.0% | **0ms / 4ms** | 0 (`0s`) | **0.0%** | 0 | $0.00000 |

- **\*Resolved-backend pricing note**: In this evaluation run, requesting `gemini-2.5-flash` resolved to `gemini-3.5-flash-lite` in `modelVersion`. The report's `$0.00295`/investigation (`$0.04719` total) was computed under the `gemini-2.5-flash` pricing key (`$0.15/1M` input, `$0.60/1M` non-thinking output, `$3.50/1M` thinking output). Re-pricing the exact same average token counts (`18,191` input / `368` output) at the configured `gemini-3.5-flash-lite` rates in [`lib/gemini/pricing.ts`](lib/gemini/pricing.ts) (`$0.30/1M` input, `$2.50/1M` output incl. thinking) yields **`~$0.00638`/investigation** ([`lib/evaluation/insights.ts`](lib/evaluation/insights.ts)). Historical JSON report numbers are left unmodified.
- **`gemini-3.1-flash-lite` pricing & failures**: Priced at `$0.25/1M` input and `$1.50/1M` output incl. thinking (`$0.00500`/investigation, `$0.07996` total). All 4 failures (`4/16 = 25.0%`) threw Zod `Invalid input: expected object, received array` on bare top-level arrays; across the 12 non-failed cases, Top-3 was `12/12` (`100.0%`), raw `modelScore` Top-1 was `12/12`, ranking Top-1 was `9/12` (`75.0%`), Evidence Recall was `100.0%`, and Cited Recall was `80.6%` ([`FAILURE_ANALYSIS.md`](FAILURE_ANALYSIS.md)). (`parseWrappedResponse` in [`lib/gemini/gemini-provider.ts`](lib/gemini/gemini-provider.ts) was subsequently added to normalize bare arrays before Zod validation.)
- **Retrieval ablation highlight (Ablation D, `n=16`, `{ docType: "runbook" }`)**: Hybrid retrieval (vector + IDF-weighted compound keywords) reached **`100.0%` (`16/16`)** Top-1 runbook match rate vs. **`81.3%` (`13/16`)** for vector-only retrieval.

### 2. Multi-Seed Mock-Provider Mechanics Harness (`n=48` Held-Out Test Split of `216` Incidents)

Committed in [`data/evaluation-report-mock-216.json`](data/evaluation-report-mock-216.json) across 3 manifest seeds (`128` dev / `40` val / `48` test). Uses the deterministic `mock` provider and `mock` embeddings (`$0.00`) to test pipeline mechanics, not Gemini reasoning:

| Evaluator (`n=48` test) | Top-1 Acc. | Top-3 Acc. | Tie Rate | Evidence Recall@5 | Cited Recall | P50 / P95 Latency | Failure Rate | Est. Cost / Inv |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `mock` | 64.6% | 89.6% | 0.0% | 100.0% | 42.7% | 1ms / 2ms | 0.0% | $0.00000 |
| `heuristic-baseline` | 27.1% | 81.3% | 33.3% | 59.4% | 45.8% | 0ms / 1ms | 0.0% | $0.00000 |

---

## Quickstart

### (a) Public Demo Mode (`DEMO_MODE=true`, Zero External Accounts)

Runs completely in memory with the 5 curated demo incidents, pre-computed ranked root causes/citations/observability rows, deterministic mock LLM/embeddings, and built-in non-admin demo login on `/login`:

```bash
npm install
DEMO_MODE=true npm run dev
```

Or try the hosted demo at https://incident-investigator-ai-mu.vercel.app. (Omitting `DEMO_MODE=true` loads the full 56-incident in-memory catalog on local startup instead.)

### (b) Local Dev + Supabase (`Postgres` + `pgvector` + Auth)

1. Copy [`.env.example`](.env.example) to `.env` (git-ignored) and set your Supabase credentials:
   - Set `SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_URL` to the **bare project origin** (`https://<project-ref>.supabase.co`, **without** `/rest/v1/` — [`lib/config/supabase-url.ts`](lib/config/supabase-url.ts) also normalizes trailing `/rest/v1`, but keep env vars clean).
   - Set `SUPABASE_SERVICE_ROLE_KEY` and `NEXT_PUBLIC_SUPABASE_ANON_KEY`. Setting a real database (`SUPABASE_URL` + `SUPABASE_SERVICE_ROLE_KEY`) without real Supabase Auth causes [`validateAuthDbConfig`](lib/config/validate-env.ts) to refuse startup rather than leaving mock auth cookies in front of persistent data.
2. Apply migrations in order in the Supabase SQL Editor:
   - [`supabase/migrations/0001_init.sql`](supabase/migrations/0001_init.sql) (enables `vector` extension, core tables, HNSW index, RLS lockdown)
   - [`supabase/migrations/0002_feedback.sql`](supabase/migrations/0002_feedback.sql)
   - [`supabase/migrations/0003_auth.sql`](supabase/migrations/0003_auth.sql) (`incidents.owner_id` FK to `auth.users`)
   - [`supabase/migrations/0004_observability.sql`](supabase/migrations/0004_observability.sql) (`investigation_metrics`)
   - [`supabase/migrations/0005_evidence_detail.sql`](supabase/migrations/0005_evidence_detail.sql) (`evidence.summary`, `evidence.similarity`, and `notify pgrst, 'reload schema';`)
3. Seed the database and start the app:

```bash
npm install
npm run seed:demo   # Loads 5 demo incidents, topology, mock-embedded runbooks, runs & metrics (never calls Gemini)
# or: npm run seed  # Loads all 56 incidents + runbooks
npm run dev
```

4. Optional configuration:
   - **Real Gemini calls**: set `GEMINI_API_KEY` (and optionally `GEMINI_MODEL`, default `gemini-3.6-flash`, and `GEMINI_EMBED_MODEL`, default `gemini-embedding-001`).
   - **One-click demo login button with real Supabase Auth**: set `DEMO_MODE=true` along with `DEMO_USER_EMAIL` and `DEMO_USER_PASSWORD` for a regular (non-admin) user in your Supabase project ([`lib/auth/demo-login.ts`](lib/auth/demo-login.ts)).
   - **Webhooks & shared rate limits**: set `ALERT_WEBHOOK_SECRET`, `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN`, `RATE_LIMIT_MAX_REQUESTS`, and `RATE_LIMIT_WINDOW_MS`.

### (c) Fault Injection & Telemetry CLI

Exercise the simulated 6-service microservice stack (`docker-compose.yml`: `gateway`, `checkout-service`, `payment-service`, `inventory-service`, `postgres`, `redis`) and investigate exported OTLP/Prometheus/Loki telemetry from the CLI:

```bash
# 1. Start the local simulator stack (Docker required)
docker compose up -d

# 2. Inject a fault and write normalized telemetry to data/fault-telemetry/<incidentId>.json
#    Presets: http_500_burst | latency_spike | db_connection_exhaustion
npm run fault:inject -- --fault http_500_burst

# 3. Run the investigation pipeline against the exported file (uses Gemini if GEMINI_API_KEY is set, else mock)
npm run investigate:telemetry -- data/fault-telemetry/<incidentId>.json
```

---

## Limitations & Trade-offs

- **Simulated `db_connection_exhaustion` fault**: `db_exhaustion` in [`simulator/services/fault-server.ts`](simulator/services/fault-server.ts) simulates pool-exhaustion latency, 500s, and metric values in HTTP handlers without saturating real Postgres connections.
- **Best-effort per-instance rate limiting & circuit breaker without Upstash**: Without `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN`, [`lib/security/rate-limit.ts`](lib/security/rate-limit.ts) falls back to an in-memory token bucket (`20` requests per `60s` per serverless instance); when configured, the Upstash limiter intentionally fails open on malformed pipeline responses. Likewise, `DEMO_MODE=true`'s `120s` Gemini fallback cooldown in [`lib/gemini/index.ts`](lib/gemini/index.ts) is per serverless instance memory rather than globally shared.
- **Mock vs. live embedding alignment in `seed:demo` and in-Node vector scan**: [`scripts/seed-demo.ts`](scripts/seed-demo.ts) (`seedDemoDataset` in [`lib/db/demo-seed.ts`](lib/db/demo-seed.ts)) always seeds deterministic mock `vector(768)` embeddings so seeding never consumes Gemini quota. When `GEMINI_API_KEY` is enabled at query time in `DEMO_MODE=true`, live query embeddings are not in the same vector space as mock-seeded vectors; [`lib/retrieval/similar-incidents.ts`](lib/retrieval/similar-incidents.ts) and [`app/incidents/[id]/page.tsx`](app/incidents/%5Bid%5D/page.tsx) surface a `mock embeddings` tag whenever mock vectors are involved. Separately, [`lib/retrieval/document-retrieval.ts`](lib/retrieval/document-retrieval.ts) computes cosine similarity in Node over `listDocuments()` rather than querying pgvector's HNSW index (`<=>`) in SQL (fine for 11 runbooks, won't scale to large corpora).
- **No password-reset backend or external sinks**: Email/password auth is implemented via Supabase Auth (`app/login/page.tsx`, `app/signup/page.tsx`), while password-reset flows, OAuth/OIDC, log drains, and PagerDuty/Slack integrations are intentionally omitted.
- **CI-validated (not locally run-tested) `docker-compose.yml` & serverless memory caveat**: [`.github/workflows/docker-check.yml`](.github/workflows/docker-check.yml) validates `docker compose config --quiet` and runs [`supabase/local-init/0000_local_auth.sql`](supabase/local-init/0000_local_auth.sql) + `0001`–`0005` against `pgvector/pgvector:pg16` with `ON_ERROR_STOP=1` in GitHub Actions (`docker-compose.yml` mounts `0000_local_auth.sql` and `0001`–`0005` into `/docker-entrypoint-initdb.d/`, and Docker was not run locally). Deploying to serverless without Supabase leaves writes ephemeral per cold start ([`lib/db/index.ts`](lib/db/index.ts)).
- **Small held-out evaluation sample (`n=16`) & benchmark caveats**: On `n=16` (`2` test incidents per fault type), a single incident flip moves Top-1 by `6.25pp`. Free-tier rate-limit retries inflated P95 latency (`59.7s–77.9s` vs. Vercel's `60s` `maxDuration`), and pointwise `METRIC-*` serialization caps non-retrieval `evidenceRecallAt5` at `62.5%` because trend tags (`memory_climb`, `error_rate_step_change`) only match inside `DOC-*` runbooks ([`FAILURE_ANALYSIS.md`](FAILURE_ANALYSIS.md)).

---

## Verification Commands

```bash
npm run typecheck
npm run lint
npm test          # 99 files / 549 tests (Vitest, mocked external providers)
npm run build
```
