# Incident Investigator Evaluation Benchmark

- **Generated at:** 2026-12-19T02:05:12.690Z
- **Dataset:** 216 synthetic incidents (128 dev / 40 validation / 48 held-out test)
- **Primary LLM model:** `mock`
- **Embedding model:** `mock`

## Benchmark Comparison (Held-Out Test Split)

| Evaluator / Model | Type | Top-1 Acc. | Top-3 Acc. | Tie Rate | Evidence Recall | Cited Evidence Recall | Unsupported Rate | P50 Latency | P95 Latency | Avg Req/Inv | Avg Tokens/Inv | Est. Cost/Inv | Total Est. Cost | Failure Rate | 429/5xx Retries |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Heuristic Baseline (per-service error/anomaly count) | heuristic | 27.1% | 81.3% | 33.3% | 59.4% | 45.8% | 0.0% | 0ms | 1ms | 0.0 | 0 | $0.0000 | $0.0000 | 0.0% | 0 |
| Mock LLM Baseline (keyword co-occurrence) | mock | 64.6% | 89.6% | 0.0% | 100.0% | 42.7% | 0.0% | 1ms | 2ms | 6.9 | 0 | $0.0000 | $0.0000 | 0.0% | 0 |

## Multi-Seed Aggregation (Mean ± 95% Confidence Interval)

| Evaluator / Model | Seeds | Top-1 Acc. | Top-3 Acc. | Evidence Recall | Cited Evidence Recall |
| --- | ---: | ---: | ---: | ---: | ---: |
| Heuristic Baseline (per-service error/anomaly count) | 3 | 25.9% ± 21.1% (n=3) | 79.6% ± 34.7% (n=3) | 60.2% ± 17.4% (n=3) | 46.5% ± 11.2% (n=3) |
| Mock LLM Baseline (keyword co-occurrence) | 3 | 64.8% ± 34.7% (n=3) | 89.8% ± 4.0% (n=3) | 100.0% ± 0.0% (n=3) | 42.6% ± 24.2% (n=3) |

## Token Usage & Cost Breakdown per Investigation

| Model | Resolved Backend Version | Avg Prompt Tokens | Avg Output Tokens | Avg Thinking Tokens | Avg Total Tokens | Est. Cost / Investigation | Pricing Basis |
| --- | --- | ---: | ---: | ---: | ---: | ---: | --- |
| `heuristic-baseline` | — | 0 | 0 | 0 | 0 | $0.0000 | Local deterministic non-LLM heuristic ($0.00) |
| `mock` | — | 0 | 0 | 0 | 0 | $0.0000 | Local deterministic mock ($0.00) |

## Ablation Experiments (Primary Model: `mock`)

| Ablation | Arm | Top-1 Acc. | Top-3 Acc. | Evidence Recall | Unsupported Rate | P50 Latency | P95 Latency |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| A. Runbook Retrieval | With retrieval | 64.6% | 89.6% | 100.0% | 0.0% | 1ms | 2ms |
| A. Runbook Retrieval | Without retrieval | 56.3% | 66.7% | 59.4% | 0.0% | 0ms | 1ms |
| B. Historical Incidents | With history | 64.6% | 89.6% | 100.0% | 0.0% | 1ms | 2ms |
| B. Historical Incidents | Without history | 64.6% | 89.6% | 100.0% | 0.0% | 1ms | 1ms |

### Scoring & Retrieval Ablations (C & D)

- **C. Ranking score vs. raw model score (Top-1 accuracy):** Ranking score 64.6% vs. raw model score 64.6%
- **D. Vector-only vs. hybrid retrieval (Top-1 runbook match rate):** Vector-only 50.0% vs. hybrid 68.8%

| Ablation | Arm | Top-1 Acc. | Top-3 Acc. | Evidence Recall | Cited Evidence Recall | Failure Rate |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| E. Topology ranking weight | topologySupport on | 64.6% | 89.6% | 100.0% | 42.7% | 0.0% |
| E. Topology ranking weight | topologySupport off | 64.6% | 89.6% | 100.0% | 42.7% | 0.0% |

## Per-Incident Test Split Breakdown

| Incident | Ground Truth | `heuristic-baseline` Top-1 | `mock` Top-1 |
| --- | --- | --- | --- |
| `INC-01-0001` | `db_connection_pool_exhaustion` | MISS: `dependency_timeout` (5ms) | PASS: `db_connection_pool_exhaustion` (3ms) |
| `INC-01-0003` | `db_connection_pool_exhaustion` | MISS: `dependency_timeout` (1ms) | PASS: `db_connection_pool_exhaustion` (2ms) |
| `INC-01-0004` | `db_connection_pool_exhaustion` | MISS: `dependency_timeout` (0ms) | PASS: `db_connection_pool_exhaustion` (2ms) |
| `INC-01-0007` | `db_connection_pool_exhaustion` | MISS: `dependency_timeout` (0ms) | PASS: `db_connection_pool_exhaustion` (2ms) |
| `INC-01-0027` | `memory_leak` | TOP-3: `bad_config_deploy` (1ms) | PASS: `memory_leak` (1ms) |
| `INC-01-0031` | `dependency_timeout` | TOP-3: `bad_config_deploy` (0ms) | TOP-3: `cpu_spike` (2ms) |
| `INC-01-0032` | `dependency_timeout` | TOP-3: `bad_config_deploy` (0ms) | TOP-3: `db_connection_pool_exhaustion` (2ms) |
| `INC-01-0044` | `cpu_spike` | PASS: `cpu_spike` (1ms) | PASS: `cpu_spike` (2ms) |
| `INC-01-0054` | `redis_unavailable` | TOP-3: `cpu_spike` (0ms) | TOP-3: `cpu_spike` (1ms) |
| `INC-01-0061` | `worker_backlog` | TOP-3: `dependency_timeout` (0ms) | PASS: `worker_backlog` (1ms) |
| `INC-01-0062` | `worker_backlog` | TOP-3: `dependency_timeout` (0ms) | PASS: `worker_backlog` (1ms) |
| `INC-01-0070` | `bad_config_deploy` | PASS: `bad_config_deploy` (1ms) | MISS: `cpu_spike` (1ms) |
| `INC-02-0009` | `db_connection_pool_exhaustion` | MISS: `dependency_timeout` (0ms) | PASS: `db_connection_pool_exhaustion` (1ms) |
| `INC-02-0012` | `db_slow_query` | TOP-3: `db_connection_pool_exhaustion` (0ms) | PASS: `db_slow_query` (1ms) |
| `INC-02-0018` | `db_slow_query` | TOP-3: `db_connection_pool_exhaustion` (1ms) | PASS: `db_slow_query` (1ms) |
| `INC-02-0020` | `memory_leak` | TOP-3: `dependency_timeout` (0ms) | TOP-3: `worker_backlog` (2ms) |
| `INC-02-0021` | `memory_leak` | TOP-3: `bad_config_deploy` (0ms) | PASS: `memory_leak` (1ms) |
| `INC-02-0025` | `memory_leak` | TOP-3: `bad_config_deploy` (1ms) | PASS: `memory_leak` (1ms) |
| `INC-02-0026` | `memory_leak` | TOP-3: `bad_config_deploy` (0ms) | PASS: `memory_leak` (2ms) |
| `INC-02-0028` | `dependency_timeout` | TOP-3: `bad_config_deploy` (0ms) | PASS: `dependency_timeout` (1ms) |
| `INC-02-0031` | `dependency_timeout` | TOP-3: `bad_config_deploy` (1ms) | PASS: `dependency_timeout` (2ms) |
| `INC-02-0038` | `cpu_spike` | PASS: `cpu_spike` (0ms) | MISS: `dependency_timeout` (1ms) |
| `INC-02-0039` | `cpu_spike` | PASS: `cpu_spike` (0ms) | PASS: `cpu_spike` (1ms) |
| `INC-02-0040` | `cpu_spike` | PASS: `cpu_spike` (0ms) | PASS: `cpu_spike` (1ms) |
| `INC-02-0044` | `cpu_spike` | PASS: `cpu_spike` (1ms) | PASS: `cpu_spike` (1ms) |
| `INC-02-0046` | `redis_unavailable` | TOP-3: `cpu_spike` (0ms) | PASS: `redis_unavailable` (1ms) |
| `INC-02-0057` | `worker_backlog` | TOP-3: `dependency_timeout` (0ms) | PASS: `worker_backlog` (1ms) |
| `INC-02-0061` | `worker_backlog` | TOP-3: `dependency_timeout` (0ms) | PASS: `worker_backlog` (1ms) |
| `INC-02-0066` | `bad_config_deploy` | PASS: `bad_config_deploy` (1ms) | MISS: `dependency_timeout` (1ms) |
| `INC-02-0067` | `bad_config_deploy` | PASS: `bad_config_deploy` (0ms) | TOP-3: `cpu_spike` (1ms) |
| `INC-03-0009` | `db_connection_pool_exhaustion` | MISS: `dependency_timeout` (0ms) | PASS: `db_connection_pool_exhaustion` (1ms) |
| `INC-03-0012` | `db_slow_query` | TOP-3: `db_connection_pool_exhaustion` (1ms) | PASS: `db_slow_query` (1ms) |
| `INC-03-0013` | `db_slow_query` | TOP-3: `db_connection_pool_exhaustion` (0ms) | PASS: `db_slow_query` (1ms) |
| `INC-03-0014` | `db_slow_query` | TOP-3: `db_connection_pool_exhaustion` (0ms) | PASS: `db_slow_query` (1ms) |
| `INC-03-0015` | `db_slow_query` | TOP-3: `cpu_spike` (0ms) | PASS: `db_slow_query` (1ms) |
| `INC-03-0024` | `memory_leak` | TOP-3: `bad_config_deploy` (0ms) | PASS: `memory_leak` (1ms) |
| `INC-03-0029` | `dependency_timeout` | TOP-3: `bad_config_deploy` (0ms) | TOP-3: `memory_leak` (2ms) |
| `INC-03-0033` | `dependency_timeout` | PASS: `dependency_timeout` (0ms) | TOP-3: `worker_backlog` (1ms) |
| `INC-03-0043` | `cpu_spike` | PASS: `cpu_spike` (1ms) | PASS: `cpu_spike` (1ms) |
| `INC-03-0046` | `redis_unavailable` | TOP-3: `cpu_spike` (0ms) | TOP-3: `cpu_spike` (1ms) |
| `INC-03-0049` | `redis_unavailable` | MISS: `cpu_spike` (1ms) | TOP-3: `cpu_spike` (1ms) |
| `INC-03-0050` | `redis_unavailable` | MISS: `cpu_spike` (0ms) | TOP-3: `db_slow_query` (1ms) |
| `INC-03-0051` | `redis_unavailable` | MISS: `cpu_spike` (0ms) | TOP-3: `db_connection_pool_exhaustion` (1ms) |
| `INC-03-0057` | `worker_backlog` | TOP-3: `dependency_timeout` (1ms) | PASS: `worker_backlog` (1ms) |
| `INC-03-0058` | `worker_backlog` | TOP-3: `dependency_timeout` (1ms) | PASS: `worker_backlog` (2ms) |
| `INC-03-0066` | `bad_config_deploy` | PASS: `bad_config_deploy` (0ms) | MISS: `cpu_spike` (1ms) |
| `INC-03-0067` | `bad_config_deploy` | PASS: `bad_config_deploy` (0ms) | TOP-3: `cpu_spike` (1ms) |
| `INC-03-0069` | `bad_config_deploy` | PASS: `bad_config_deploy` (0ms) | MISS: `worker_backlog` (1ms) |

## Methodology & Notes

- Generated with the default mock LLM/embedding providers (no GEMINI_API_KEY set) alongside the deterministic non-LLM heuristic baseline; this is a baseline for the pipeline's mechanics, not a claim about Gemini's diagnostic quality.
- The mock LLM matches candidate faults by keyword co-occurrence in evidence text, without judging whether a metric's *value* is anomalous. Re-running with a real GEMINI_API_KEY benchmarks live Gemini models and records real token usage and latency.
- Heuristic baseline ranks candidate root causes strictly from per-service raw log error/warning volume and time-series metric anomalies mapped across the static service topology (zero LLM calls, $0.00 cost).
- evidenceRecallAt5 is computed against the full evidence catalog per case (not only the top 5 retrieved documents, since log/metric evidence is attached directly rather than retrieved by similarity).
- Multi-seed aggregation groups held-out test cases by manifest seed (3 seeds) and reports the mean ± 95% confidence interval across seeds using Student's t critical values.
- Ablation E compares topologySupport on vs off in the ranking score blend; the topology prompt block stays in both arms, so this measures ranking weight only.
