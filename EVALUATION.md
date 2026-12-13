# Incident Investigator Evaluation Benchmark

- **Generated at:** 2026-12-13T20:18:07.704Z
- **Dataset:** 56 synthetic incidents (32 dev / 8 validation / 16 held-out test)
- **Primary LLM model:** `gemini-3.1-flash-lite`
- **Embedding model:** `gemini-embedding-001`

## Benchmark Comparison (Held-Out Test Split)

| Evaluator / Model | Type | Top-1 Acc. | Top-3 Acc. | Tie Rate | Evidence Recall | Cited Evidence Recall | Unsupported Rate | P50 Latency | P95 Latency | Avg Req/Inv | Avg Tokens/Inv | Est. Cost/Inv | Total Est. Cost | Failure Rate | 429/5xx Retries |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Heuristic Baseline (per-service error/anomaly count) | heuristic | 25.0% | 87.5% | 37.5% | 25.0% | 20.8% | 0.0% | 0ms | 4ms | 0.0 | 0 | $0.0000 | $0.0000 | 0.0% | 0 |
| gemini-2.5-flash (backend: gemini-3.5-flash-lite) | llm | 93.8% | 100.0% | 12.5% | 31.3% | 24.0% | 1.2% | 5631ms | 47570ms | 5.9 | 18,925 | $0.00304 | $0.04871 | 0.0% | 3 |
| gemini-3.1-flash-lite | llm | 75.0% | 100.0% | 18.8% | 31.3% | 26.0% | 0.0% | 9114ms | 54696ms | 6.3 | 20,799 | $0.00588 | $0.09402 | 0.0% | 3 |

## Token Usage & Cost Breakdown per Investigation

| Model | Resolved Backend Version | Avg Prompt Tokens | Avg Output Tokens | Avg Thinking Tokens | Avg Total Tokens | Est. Cost / Investigation | Pricing Basis |
| --- | --- | ---: | ---: | ---: | ---: | ---: | --- |
| `heuristic-baseline` | — | 0 | 0 | 0 | 0 | $0.0000 | Local deterministic non-LLM heuristic ($0.00) |
| `gemini-2.5-flash` | gemini-3.5-flash-lite | 18,468 | 457 | 0 | 18,925 | $0.00304 | Gemini 2.5 Flash standard rate ($0.15/1M input, $0.60/1M non-thinking output, $3.50/1M thinking output) |
| `gemini-3.1-flash-lite` | gemini-3.1-flash-lite | 20,258 | 541 | 0 | 20,799 | $0.00588 | Gemini 3.1 Flash-Lite standard rate ($0.25/1M input, $1.50/1M output incl. thinking) |

## Ablation Experiments (Primary Model: `gemini-3.1-flash-lite`)

| Ablation | Arm | Top-1 Acc. | Top-3 Acc. | Evidence Recall | Unsupported Rate | P50 Latency | P95 Latency |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| A. Runbook Retrieval | With retrieval | 75.0% | 100.0% | 31.3% | 0.0% | 9114ms | 54696ms |
| A. Runbook Retrieval | Without retrieval | 62.5% | 100.0% | 25.0% | 0.0% | 11263ms | 36045ms |
| B. Historical Incidents | With history | 75.0% | 100.0% | 31.3% | 0.0% | 9114ms | 54696ms |
| B. Historical Incidents | Without history | 62.5% | 100.0% | 31.3% | 0.0% | 9727ms | 42065ms |

### Scoring & Retrieval Ablations (C & D)

- **C. Ranking score vs. raw model score (Top-1 accuracy):** Ranking score 75.0% vs. raw model score 100.0%
- **D. Vector-only vs. hybrid retrieval (Top-1 runbook match rate):** Vector-only 25.0% vs. hybrid 25.0%

## Per-Incident Test Split Breakdown

| Incident | Ground Truth | `heuristic-baseline` Top-1 | `gemini-2.5-flash` Top-1 | `gemini-3.1-flash-lite` Top-1 |
| --- | --- | --- | --- | --- |
| `INC-0002` | `db_connection_pool_exhaustion` | MISS: `dependency_timeout` (4ms) | PASS: `db_connection_pool_exhaustion` (2583ms) | PASS: `db_connection_pool_exhaustion` (11771ms) |
| `INC-0005` | `db_connection_pool_exhaustion` | MISS: `dependency_timeout` (1ms) | PASS: `db_connection_pool_exhaustion` (4316ms) | TOP-3: `dependency_timeout` (8501ms) |
| `INC-0012` | `db_slow_query` | TOP-3: `db_connection_pool_exhaustion` (0ms) | PASS: `db_slow_query` (3893ms) | PASS: `db_slow_query` (8701ms) |
| `INC-0013` | `db_slow_query` | TOP-3: `db_connection_pool_exhaustion` (0ms) | PASS: `db_slow_query` (3721ms) | PASS: `db_slow_query` (4900ms) |
| `INC-0017` | `memory_leak` | TOP-3: `bad_config_deploy` (0ms) | PASS: `memory_leak` (16955ms) | TOP-3: `dependency_timeout` (9114ms) |
| `INC-0021` | `memory_leak` | TOP-3: `bad_config_deploy` (1ms) | TOP-3: `dependency_timeout` (34516ms) | PASS: `memory_leak` (54696ms) |
| `INC-0025` | `dependency_timeout` | TOP-3: `bad_config_deploy` (0ms) | PASS: `dependency_timeout` (5631ms) | PASS: `dependency_timeout` (12332ms) |
| `INC-0027` | `dependency_timeout` | TOP-3: `bad_config_deploy` (0ms) | PASS: `dependency_timeout` (7371ms) | PASS: `dependency_timeout` (7467ms) |
| `INC-0032` | `cpu_spike` | PASS: `cpu_spike` (1ms) | PASS: `cpu_spike` (46181ms) | TOP-3: `dependency_timeout` (38569ms) |
| `INC-0034` | `cpu_spike` | PASS: `cpu_spike` (0ms) | PASS: `cpu_spike` (3584ms) | PASS: `cpu_spike` (5012ms) |
| `INC-0037` | `redis_unavailable` | TOP-3: `cpu_spike` (0ms) | PASS: `redis_unavailable` (5222ms) | PASS: `redis_unavailable` (11372ms) |
| `INC-0041` | `redis_unavailable` | TOP-3: `cpu_spike` (0ms) | PASS: `redis_unavailable` (2661ms) | PASS: `redis_unavailable` (8088ms) |
| `INC-0044` | `worker_backlog` | TOP-3: `dependency_timeout` (1ms) | PASS: `worker_backlog` (47570ms) | TOP-3: `dependency_timeout` (36457ms) |
| `INC-0046` | `worker_backlog` | TOP-3: `dependency_timeout` (0ms) | PASS: `worker_backlog` (5810ms) | PASS: `worker_backlog` (9830ms) |
| `INC-0055` | `bad_config_deploy` | PASS: `bad_config_deploy` (0ms) | PASS: `bad_config_deploy` (6931ms) | PASS: `bad_config_deploy` (9624ms) |
| `INC-0056` | `bad_config_deploy` | PASS: `bad_config_deploy` (0ms) | PASS: `bad_config_deploy` (10137ms) | PASS: `bad_config_deploy` (8191ms) |

## Methodology & Notes

- Benchmarked against the real Gemini API on the held-out test split (n=16) alongside the deterministic non-LLM heuristic baseline.
- Gemini 2.5 Pro (gemini-2.5-pro) returned HTTP 404 (no longer available to new users), Pro preview / Gemini 4 Pro tiers had free-tier quota limit: 0, and gemini-3.6-flash had a 20 requests/day free-tier cap, so the live benchmark compares gemini-2.5-flash vs. gemini-3.1-flash-lite (primary ablation arm: gemini-3.1-flash-lite) vs. the non-LLM heuristic baseline.
- Heuristic baseline ranks candidate root causes strictly from per-service raw log error/warning volume and time-series metric anomalies mapped across the static service topology (zero LLM calls, zero embeddings, $0.00 cost).
- Estimated token cost per investigation applies published Gemini API standard paid-tier USD rates (ai.google.dev/gemini-api/docs/pricing) to measured prompt, output, and thinking token counts from usageMetadata; actual free-tier out-of-pocket spend is $0.
- evidenceRecallAt5 is computed against the full evidence catalog per case (preserving the pipeline contract), while citedEvidenceRecall measures expected evidence tag coverage within the top prediction's cited evidence items.
- Embeddings for the 11 runbooks, 56 historical incident summaries, and 16 test incident queries were pre-warmed and memoized in scripts/evaluate.ts so all benchmarked models experienced identical retrieval latency.
