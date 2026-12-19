# Incident Investigator Evaluation Benchmark

- **Generated at:** 2026-12-13T20:48:24.401Z
- **Dataset:** 56 synthetic incidents (32 dev / 8 validation / 16 held-out test)
- **Primary LLM model:** `gemini-3.1-flash-lite`
- **Embedding model:** `gemini-embedding-001`

## Benchmark Comparison (Held-Out Test Split)

| Evaluator / Model | Type | Top-1 Acc. | Top-3 Acc. | Tie Rate | Evidence Recall | Cited Evidence Recall | Unsupported Rate | P50 Latency | P95 Latency | Avg Req/Inv | Avg Tokens/Inv | Est. Cost/Inv | Total Est. Cost | Failure Rate | 429/5xx Retries |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Heuristic Baseline (per-service error/anomaly count) | heuristic | 25.0% | 87.5% | 37.5% | 62.5% | 45.8% | 0.0% | 0ms | 4ms | 0.0 | 0 | $0.0000 | $0.0000 | 0.0% | 0 |
| gemini-2.5-flash (backend: gemini-3.5-flash-lite) | llm | 100.0% | 100.0% | 0.0% | 100.0% | 100.0% | 0.0% | 8121ms | 77911ms | 5.4 | 18,559 | $0.00295 | $0.04719 | 0.0% | 9 |
| gemini-3.1-flash-lite | llm | 56.3% | 75.0% | 0.0% | 75.0% | 60.4% | 0.0% | 6143ms | 59668ms | 4.8 | 17,867 | $0.00500 | $0.07996 | 25.0% | 2 |

## Token Usage & Cost Breakdown per Investigation

| Model | Resolved Backend Version | Avg Prompt Tokens | Avg Output Tokens | Avg Thinking Tokens | Avg Total Tokens | Est. Cost / Investigation | Pricing Basis |
| --- | --- | ---: | ---: | ---: | ---: | ---: | --- |
| `heuristic-baseline` | — | 0 | 0 | 0 | 0 | $0.0000 | Local deterministic non-LLM heuristic ($0.00) |
| `gemini-2.5-flash` | gemini-3.5-flash-lite | 18,191 | 368 | 0 | 18,559 | $0.00295 | Gemini 2.5 Flash standard rate ($0.15/1M input, $0.60/1M non-thinking output, $3.50/1M thinking output) |
| `gemini-3.1-flash-lite` | gemini-3.1-flash-lite | 17,443 | 425 | 0 | 17,867 | $0.00500 | Gemini 3.1 Flash-Lite standard rate ($0.25/1M input, $1.50/1M output incl. thinking) |

## Ablation Experiments (Primary Model: `gemini-3.1-flash-lite`)

| Ablation | Arm | Top-1 Acc. | Top-3 Acc. | Evidence Recall | Unsupported Rate | P50 Latency | P95 Latency |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| A. Runbook Retrieval | With retrieval | 56.3% | 75.0% | 75.0% | 0.0% | 6143ms | 59668ms |
| A. Runbook Retrieval | Without retrieval | 68.8% | 100.0% | 62.5% | 0.0% | 7269ms | 66969ms |
| B. Historical Incidents | With history | 56.3% | 75.0% | 75.0% | 0.0% | 6143ms | 59668ms |
| B. Historical Incidents | Without history | 62.5% | 87.5% | 87.5% | 0.0% | 7269ms | 59944ms |

### Scoring & Retrieval Ablations (C & D)

- **C. Ranking score vs. raw model score (Top-1 accuracy):** Ranking score 56.3% vs. raw model score 75.0%
- **D. Vector-only vs. hybrid retrieval (Top-1 runbook match rate):** Vector-only 81.3% vs. hybrid 100.0%

## Per-Incident Test Split Breakdown

| Incident | Ground Truth | `heuristic-baseline` Top-1 | `gemini-2.5-flash` Top-1 | `gemini-3.1-flash-lite` Top-1 |
| --- | --- | --- | --- | --- |
| `INC-0002` | `db_connection_pool_exhaustion` | MISS: `dependency_timeout` (4ms) | PASS: `db_connection_pool_exhaustion` (15384ms) | FAILED |
| `INC-0005` | `db_connection_pool_exhaustion` | MISS: `dependency_timeout` (1ms) | PASS: `db_connection_pool_exhaustion` (26064ms) | TOP-3: `dependency_timeout` (5279ms) |
| `INC-0012` | `db_slow_query` | TOP-3: `db_connection_pool_exhaustion` (0ms) | PASS: `db_slow_query` (11057ms) | PASS: `db_slow_query` (5936ms) |
| `INC-0013` | `db_slow_query` | TOP-3: `db_connection_pool_exhaustion` (1ms) | PASS: `db_slow_query` (3600ms) | PASS: `db_slow_query` (8192ms) |
| `INC-0017` | `memory_leak` | TOP-3: `bad_config_deploy` (0ms) | PASS: `memory_leak` (77911ms) | TOP-3: `dependency_timeout` (6143ms) |
| `INC-0021` | `memory_leak` | TOP-3: `bad_config_deploy` (0ms) | PASS: `memory_leak` (30618ms) | TOP-3: `dependency_timeout` (59668ms) |
| `INC-0025` | `dependency_timeout` | TOP-3: `bad_config_deploy` (0ms) | PASS: `dependency_timeout` (8121ms) | FAILED |
| `INC-0027` | `dependency_timeout` | TOP-3: `bad_config_deploy` (1ms) | PASS: `dependency_timeout` (3858ms) | PASS: `dependency_timeout` (7633ms) |
| `INC-0032` | `cpu_spike` | PASS: `cpu_spike` (0ms) | PASS: `cpu_spike` (3584ms) | FAILED |
| `INC-0034` | `cpu_spike` | PASS: `cpu_spike` (0ms) | PASS: `cpu_spike` (3481ms) | PASS: `cpu_spike` (9318ms) |
| `INC-0037` | `redis_unavailable` | TOP-3: `cpu_spike` (0ms) | PASS: `redis_unavailable` (3378ms) | PASS: `redis_unavailable` (39731ms) |
| `INC-0041` | `redis_unavailable` | TOP-3: `cpu_spike` (0ms) | PASS: `redis_unavailable` (3584ms) | PASS: `redis_unavailable` (10769ms) |
| `INC-0044` | `worker_backlog` | TOP-3: `dependency_timeout` (0ms) | PASS: `worker_backlog` (6148ms) | PASS: `worker_backlog` (6537ms) |
| `INC-0046` | `worker_backlog` | TOP-3: `dependency_timeout` (1ms) | PASS: `worker_backlog` (36859ms) | FAILED |
| `INC-0055` | `bad_config_deploy` | PASS: `bad_config_deploy` (0ms) | PASS: `bad_config_deploy` (77413ms) | PASS: `bad_config_deploy` (17109ms) |
| `INC-0056` | `bad_config_deploy` | PASS: `bad_config_deploy` (0ms) | PASS: `bad_config_deploy` (19764ms) | PASS: `bad_config_deploy` (4601ms) |

## Methodology & Notes

- Benchmarked against the real Gemini API on the held-out test split (n=16) alongside the deterministic non-LLM heuristic baseline.
- Gemini 2.5 Pro (gemini-2.5-pro) returned HTTP 404 (no longer available to new users), Pro preview / Gemini 4 Pro tiers had free-tier quota limit: 0, and gemini-3.6-flash had a 20 requests/day free-tier cap, so the live benchmark compares gemini-2.5-flash vs. gemini-3.1-flash-lite (primary ablation arm: gemini-3.1-flash-lite) vs. the non-LLM heuristic baseline.
- Heuristic baseline ranks candidate root causes strictly from per-service raw log error/warning volume and time-series metric anomalies mapped across the static service topology (zero LLM calls, zero embeddings, $0.00 cost).
- Estimated token cost per investigation applies published Gemini API standard paid-tier USD rates (ai.google.dev/gemini-api/docs/pricing) to measured prompt, output, and thinking token counts from usageMetadata; actual free-tier out-of-pocket spend is $0.
- `gemini-2.5-flash` resolved to the `gemini-3.5-flash-lite` backend in this run. Its reported cost (~$0.00295/investigation) uses the `gemini-2.5-flash` pricing key. Re-pricing the same average tokens with the configured `gemini-3.5-flash-lite` rates in `lib/gemini/pricing.ts` ($0.30/1M input, $2.50/1M output) yields ~$0.00638/investigation. Historical report numbers are left unchanged.
- evidenceRecallAt5 is computed against the full evidence catalog per case (preserving the pipeline contract), while citedEvidenceRecall measures expected evidence tag coverage within the top prediction's cited evidence items.
- Embeddings for the 11 runbooks, 56 historical incident summaries, and 16 test incident queries were pre-warmed and memoized in scripts/evaluate.ts so all benchmarked models experienced identical retrieval latency.
