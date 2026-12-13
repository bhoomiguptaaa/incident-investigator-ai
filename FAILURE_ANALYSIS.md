# Failure Analysis: Evidence Recall, Retrieval Matching, and Top-1 Ranking

## Executive Summary

On the held-out test split (`n=16` of `56` synthetic incidents; embedding model `gemini-embedding-001`), pre-fix benchmark results were stuck at `31.3%` Evidence Recall (`24.0%–26.0%` Cited Evidence Recall) across both Gemini models, `25.0%` on Ablation D (both vector-only and hybrid Top-1 runbook match rate), and `100.0% -> 75.0%` Top-1 drop in Ablation C for `gemini-3.1-flash-lite`.

Targeted fixes to query summarization (`lib/investigation/summary.ts`), evidence catalog selection and truncation (`lib/investigation/evidence-catalog.ts`), evidence tag synonym matching (`lib/evaluation/evidence-tags.ts`), IDF-weighted compound retrieval (`lib/retrieval/document-retrieval.ts`), citation prompting (`lib/gemini/prompts.ts`), ranking feature hygiene (`lib/investigation/pipeline.ts`), and Ablation D runbook filtering (`scripts/evaluate.ts`) produced the following post-fix outcomes:

- **`gemini-2.5-flash` (resolved backend: `gemini-3.5-flash-lite`)**: Top-1 improved `93.8% -> 100.0%` (`16/16`), Evidence Recall `31.3% -> 100.0%`, Cited Evidence Recall `24.0% -> 100.0%`, Unsupported Rate `1.2% -> 0.0%`, Tie Rate `12.5% -> 0.0%`, with `0.0%` failure rate.
- **Ablation D (Top-1 Runbook Match Rate)**: Vector-only improved `25.0% -> 81.3%` (`13/16`), and Hybrid improved `25.0% -> 100.0%` (`16/16`).
- **`heuristic-baseline`**: Evidence Recall improved `25.0% -> 62.5%` and Cited Evidence Recall improved `20.8% -> 45.8%` with `0.0%` failure rate (Top-1 unchanged at `25.0%`).
- **`gemini-3.1-flash-lite`**: Evidence Recall improved `31.3% -> 75.0%` (`100.0%` across the 12 non-failed cases) and Cited Evidence Recall improved `26.0% -> 60.4%` (`80.6%` across the 12 non-failed cases), but overall Top-1 fell `75.0% -> 56.3%` due to 4/16 (`25.0%`) JSON schema failures (`Invalid input: expected object, received array`) and 3 Top-1 ranking overrides (`INC-0005`, `INC-0017`, `INC-0021`).

---

## 1. Before vs. After Metric Comparison

### Primary Evaluators (Held-Out Test Split, `n=16`)

| Evaluator / Model | Period | Top-1 Acc. | Top-3 Acc. | Tie Rate | Evidence Recall | Cited Evidence Recall | Unsupported Rate | Failure Rate | P50 / P95 Latency | Avg Tokens/Inv | Est. Cost/Inv |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `heuristic-baseline` | Before | 25.0% | 87.5% | 37.5% | 25.0% | 20.8% | 0.0% | 0.0% | 0ms / 4ms | 0 | $0.0000 |
| `heuristic-baseline` | After | 25.0% | 87.5% | 37.5% | **62.5%** | **45.8%** | 0.0% | 0.0% | 0ms / 4ms | 0 | $0.0000 |
| `gemini-2.5-flash` | Before | 93.8% | 100.0% | 12.5% | 31.3% | 24.0% | 1.2% | 0.0% | 5631ms / 47570ms | 18,925 | $0.00304 |
| `gemini-2.5-flash` | After | **100.0%** | **100.0%** | **0.0%** | **100.0%** | **100.0%** | **0.0%** | **0.0%** | 8121ms / 77911ms | 18,559 | $0.00295 |
| `gemini-3.1-flash-lite` | Before | 75.0% | 100.0% | 18.8% | 31.3% | 26.0% | 0.0% | 0.0% | 9114ms / 54696ms | 20,799 | $0.00588 |
| `gemini-3.1-flash-lite` | After | 56.3% | 75.0% | 0.0% | **75.0%** | **60.4%** | 0.0% | 25.0% | 6143ms / 59668ms | 17,867 | $0.00500 |

> **Note on `gemini-3.1-flash-lite` non-failed subset (`12/16`)**: All 4 failed cases (`INC-0002`, `INC-0025`, `INC-0032`, `INC-0046`) contribute `0.0` to accuracy and recall. Across the `12/16` succeeded cases, `gemini-3.1-flash-lite` achieved `100.0%` (`12/12`) Top-3 accuracy, `100.0%` (`12/12`) raw `modelScore` Top-1 accuracy, `75.0%` (`9/12`) ranking Top-1 accuracy, `100.0%` Evidence Recall, and `80.6%` Cited Evidence Recall.

### Ablation Experiments (Primary Ablation Model: `gemini-3.1-flash-lite`)

| Ablation | Arm / Metric | Before | After | Delta | Notes |
| --- | --- | ---: | ---: | ---: | --- |
| A. Runbook Retrieval | With retrieval (Top-1 / Ev. Recall / Cited) | 75.0% / 31.3% / 26.0% | 56.3% / **75.0%** / **60.4%** | -18.7pp / **+43.7pp** / **+34.4pp** | 4 schema failures (`25.0%`) in After primary arm |
| A. Runbook Retrieval | Without retrieval (Top-1 / Ev. Recall / Cited) | 62.5% / 25.0% / 13.5% | **68.8%** / **62.5%** / **31.3%** | **+6.3pp** / **+37.5pp** / **+17.8pp** | `0.0%` failure rate without `DOC-*` catalog entries |
| B. Historical Incidents | Without history (Top-1 / Ev. Recall / Cited) | 62.5% / 31.3% / 14.6% | 62.5% / **87.5%** / **69.8%** | 0.0pp / **+56.2pp** / **+55.2pp** | 2 schema failures (`12.5%`: `INC-0002`, `INC-0056`) |
| C. Ranking vs. Model Score | Ranking Top-1 / Raw Model Top-1 | 75.0% / 100.0% | 56.3% / 75.0% | -18.7pp / -25.0pp | Raw model was `12/12` on non-failed cases; ranking flipped `3` (`INC-0005`, `INC-0017`, `INC-0021`) |
| D. Vector-only vs. Hybrid | Vector-only Top-1 Runbook Match Rate | 25.0% | **81.3%** | **+56.3pp** | Filtered to `{ docType: "runbook" }` (`13/16`) |
| D. Vector-only vs. Hybrid | Hybrid Top-1 Runbook Match Rate | 25.0% | **100.0%** | **+75.0pp** | IDF + compound tokens + `{ docType: "runbook" }` (`16/16`) |

---

## 2. Root Causes Identified and Fixes Implemented

### A. `lib/investigation/summary.ts` — High-Volume Baseline Telemetry Crowding Out Fault Queries
- **Root cause**: `buildIncidentSummary` previously sorted log groups strictly by summed `count` (`MAX_LOG_SIGNALS = 6`) and metric highlights strictly by `Math.abs(peakValue)` (`MAX_METRIC_HIGHLIGHTS = 6`). Across the `50–75` log rows per test incident, healthy `info` templates (`gateway: request routed successfully` up to `x41`, `checkout-service: checkout request completed` up to `x36`, `redis: cache hit`, `postgres: query completed within expected latency`, `payment-service: payment processed successfully`) filled the log slots and evicted `[fatal] payment-service: payment-service out of memory, process restarting` (`x1`), `[info] checkout-service: config_deployed` (`x1`), and moderate-count `warn`/`error` fault signals (`postgres: slow query detected`, `redis connection refused`). On metrics, steady baseline `payment-service memory_mb` (`~295–325`) always beat anomalous lower-magnitude metrics (`checkout-service error_rate` jumping `0.54 -> 45.86`, `inventory-service cache_hit_rate` dropping `85.86 -> 0`, `postgres db_load` rising `28.5 -> 89.09`). Because `retrieveHybrid` and `findSimilarIncidents` embed `buildIncidentSummary(...)`, retrieval queries resembled healthy traffic on `payment-service` and repeatedly matched `dependency_timeout` or `service-payment-service`.
- **Fix**: Sorted logs by `LOG_LEVEL_PRIORITY` (`fatal > error > warn > info > debug`), prioritized single-occurrence `info` state-change templates (`occurrences === 1`) ahead of repeated `info` traffic, raised `MAX_LOG_SIGNALS` to `8`, and scored metric series by normalized deviation from earliest baseline median (`|value - earliestBaseline| / max(|earliestBaseline|, 1.0) > 0.6`), suppressing flat baseline metrics whenever anomalous series exist and explicitly formatting drops (`dropped from X to Y`).

### B. `lib/investigation/evidence-catalog.ts` — Raw Count/Magnitude Caps and 200-Char Runbook Truncation
- **Root cause**: `buildEvidenceCatalog` caps `LOG-*` (`40` of `50–75` rows) and `METRIC-*` (`40` of `224–316` rows), and previously built `DOC-*` summaries via `document.body.slice(0, 200)`:
  1. Sorting raw log rows by `b.count - a.count` dropped single-occurrence `fatal` OOM logs (`INC-0017`, `INC-0021`) and `config_deployed` (`INC-0055`, `INC-0056`) below repeated `info x5` rows.
  2. Sorting metric rows by `Math.abs(b.value) - Math.abs(a.value)` evicted low-magnitude anomalous series (`error_rate`, `cache_hit_rate`, `db_load`) behind `300+` baseline `memory_mb` rows.
  3. Truncating `DOC-*` at `200` chars cut off every `~2,000–2,300`-char runbook inside `# Runbook` / `## Summary`, before `## Symptoms` bullet terms (`step change` + `config_deployed`, `memory_mb climbs`, `queue grows` + `processing delay`, `query_duration_ms spikes`, `retries`, `downstream`) ever appeared in `evidenceCatalog`. Even when `bad_config_deploy` was retrieved pre-fix, only the first two incidents saw `config_deployed` past char ~200 (`+2 * 0.5 / 16 = +6.25%`, moving Evidence Recall from `25.0%` baseline to `31.3%`).
- **Fix**: `selectLogEvidence` preserves severity order (`fatal > error > warn`) and guarantees at least one slot per distinct log template before filling remaining slots with repeated `info` rows; `selectMetricEvidence` ranks samples by normalized deviation from each `(service, metric)` series' early baseline; and `MAX_DOC_SUMMARY_CHARS` was increased from `200` to `800`.

### C. `lib/evaluation/evidence-tags.ts` — Literal Keyword Mismatch Against Simulator Phrasing
- **Root cause**: `evidenceTagMatches` split each snake_case expected evidence tag on `_` (keeping words `>2` chars) and required every word as a literal case-insensitive substring (`keywords.every((k) => lowerSummary.includes(k))`). This failed valid phrasing variants produced by the simulator logs and runbooks—for example `"out of memory"` vs `oom`, `"increasing"`/`"growing"` vs `increase`/`growth`, `"redis"` vs `cache`, `"retrying"` vs `retry`, `"elevated"` vs `increase`/`spike`, and `"immediately"`/`"jump"` vs `step`/`change`.
- **Fix**: Added `KEYWORD_VARIANTS` per concept while retaining the strict conjunction over all significant tag words, preventing single common words (e.g., `"pool"` alone for `db_pool_at_limit`) from matching unrelated summaries while crediting real phrasing equivalents (`checkout API latency elevated` -> `checkout_latency_increase`, `payment-service out of memory, process restarting` -> `oom_restart`, `redis connection refused` -> `cache_connection_error`).

### D. `lib/retrieval/document-retrieval.ts` & `scripts/evaluate.ts` — Unweighted Overlap & Unfiltered Ablation D
- **Root cause**:
  1. `retrieveHybrid` previously scored `keywordOverlap` as unweighted `matches / queryTokens.size` on `[a-z0-9]+` tokens, letting generic vocabulary shared across runbooks and service descriptions (`service`, `payment`, `checkout`, `latency`, `error`) dominate high-specificity telemetry tokens (`queue_depth`, `processing_delay_ms`, `query_duration_ms`, `cache_hit_rate`).
  2. `runAblationD` evaluated both `retrieveByVectorOnly` and `retrieveHybrid` across all 11 documents (8 fault runbooks + 3 `service_description` docs `service-checkout-service`, `service-payment-service`, `service-worker-service`) without `{ docType: "runbook" }`. Because `expectedDocId` is always a fault slug, retrieving `service-*` counted as an automatic miss, leaving Ablation D stuck at `25.0%` for both vector-only and hybrid.
- **Fix**: Added compound snake_case token extraction (`[a-z0-9]+(?:_[a-z0-9]+)+`) and smoothed corpus IDF weighting (`Math.log((docCount + 1) / (freq + 1)) + 1`) in `retrieveHybrid`, added `{ docType }` filtering support to `retrieveByVectorOnly` matching `retrieveHybrid`, and passed `{ docType: "runbook" }` to both arms in `runAblationD`.

### E. Supporting Pipeline & Prompt Adjustments (`lib/gemini/prompts.ts`, `lib/investigation/pipeline.ts`)
- Added an explicit rule in `buildCandidatesPrompt` instructing models to cite supporting `LOG-*`, `METRIC-*`, and `DOC-*` IDs so `citedEvidenceRecall` tracks `evidenceRecallAt5` (`24.0% -> 100.0%` on `gemini-2.5-flash`).
- Updated `runInvestigation` in `pipeline.ts` to keep `document` similarities separate from `incident` similarities in `retrievalSimilarity`, smooth `historicalMatch` (`0.5 * top + 0.5 * citedMax` vs `0.8 * top`) to reduce bias from unlabeled symptom-only `INC-*` citations, and split `evidenceCoverage` (`EVIDENCE_COVERAGE_TARGET = 4`) as `0.75 * hardTelemetry + 0.25 * docSupport` while preserving `computeRankingScore`'s `0.35 / 0.30 / 0.20 / 0.15` weights.

---

## 3. Case-by-Case Breakdown

### A. Pre-Fix Missed Evidence Tags Resolved Across All 16 Held-Out Test Cases

| Incidents | Ground Truth | Expected Evidence Tags | Pre-Fix Catalog Gap | Post-Fix Status (`gemini-2.5-flash`) |
| --- | --- | --- | --- | --- |
| `INC-0002`, `INC-0005` | `db_connection_pool_exhaustion` | `db_pool_at_limit`, `connection_timeout`, `worker_retry` | Already matched in logs (`3/3`), though noisy `info` counts dominated summaries | **PASS** Top-1 (`2/2`), **100%** catalog & cited recall |
| `INC-0012`, `INC-0013` | `db_slow_query` | `query_duration_spike`, `checkout_latency_increase` | Missed `checkout_latency_increase` (`"elevated"` vs `"increase"`) and `query_duration_spike` (200-char runbook cutoff + missed retrieval) | **PASS** Top-1 (`2/2`), **100%** catalog & cited recall (`LOG-3` + `DOC-1`) |
| `INC-0017`, `INC-0021` | `memory_leak` | `memory_climb`, `oom_restart` | Evicted `fatal` OOM `x1` log below `info x5`, literal `"oom"` missed `"out of memory"`, and `memory_climb` cut off past 200 chars; caused `INC-0021` Top-1 miss on `gemini-2.5-flash` | **PASS** Top-1 (`2/2`, including `INC-0021`), **100%** catalog & cited recall (`LOG-1` + `DOC-1`) |
| `INC-0025`, `INC-0027` | `dependency_timeout` | `upstream_timeout`, `retry_storm` | Missed `retry_storm` (`"retrying"` vs `"retry"` and `storm` only past 200 chars in runbook `## Symptoms`) | **PASS** Top-1 (`2/2`), **100%** catalog & cited recall (`LOG-1` + `DOC-1`) |
| `INC-0032`, `INC-0034` | `cpu_spike` | `cpu_saturation`, `downstream_latency_growth` | Missed `downstream_latency_growth` (`DOC-*` cut off before `## Symptoms`) | **PASS** Top-1 (`2/2`), **100%** catalog & cited recall (`LOG-1` + `DOC-1`) |
| `INC-0037`, `INC-0041` | `redis_unavailable` | `cache_connection_error`, `db_load_increase` | Missed `"cache"` (`"redis"` in logs), `"increase"` (`"increasing"` in logs), and `cache_hit_rate`/`db_load` metrics displaced by `memory_mb` | **PASS** Top-1 (`2/2`), **100%** catalog & cited recall (`LOG-2` + `LOG-6` + `DOC-1`) |
| `INC-0044`, `INC-0046` | `worker_backlog` | `queue_depth_growth`, `processing_delay_growth` | Missed `"growth"` (`"growing"` in `queue depth growing`), `"delayed"` vs `"delay"`, and `worker_backlog.md` drowned by `payment-service` terms | **PASS** Top-1 (`2/2`), **100%** catalog & cited recall (`LOG-3` + `DOC-1`) |
| `INC-0055`, `INC-0056` | `bad_config_deploy` | `config_deployed`, `error_rate_step_change` | Evicted `info` `config_deployed` (`x1`) below `info x5` noise, displaced `error_rate` metrics (`45.86`), and cut off `step change` past 200 chars | **PASS** Top-1 (`2/2`), **100%** catalog & cited recall (`LOG-12` + `DOC-1`) |

### B. Post-Fix Errors & Remaining Gaps (`gemini-3.1-flash-lite`)

While `gemini-2.5-flash` achieved `100.0%` (`16/16`) across Top-1, Top-3, Evidence Recall, and Cited Evidence Recall, `gemini-3.1-flash-lite` exhibited 7 Top-1 failures/misses (`4` schema crashes, `3` ranking overrides):

1. **JSON Wrapper Schema Crashes (`4/16 = 25.0%` failureRate in primary arm; `2/16` in Ablation B)**
   - **`INC-0002`** (`db_connection_pool_exhaustion`), **`INC-0025`** (`dependency_timeout`), **`INC-0032`** (`cpu_spike`), **`INC-0046`** (`worker_backlog`) in the primary arm (plus **`INC-0002`** and **`INC-0056`** in Ablation B).
   - **Concrete reason**: Every failure threw the identical Zod validation error from `lib/gemini/gemini-provider.ts`: `Invalid input: expected object, received array`. Because `callGenerateContent` sends `generationConfig: { responseMimeType: "application/json" }` without a `responseSchema`, `gemini-3.1-flash-lite` intermittently returned a top-level JSON array (`[...]` instead of `{"candidates":[...]}`, `{"confirmedEvidenceIds":[...]}`, or `{"actions":[...]}`) on longer prompts containing `800`-char `DOC-*` entries. Notice `INC-0032` had previously failed Top-1 due to `dependency_timeout` ranking BEFORE and failed due to this schema mismatch AFTER, while Ablation A (`withoutRetrieval`, shorter prompt without `DOC-*`) had `0.0%` schema failures.

2. **Top-1 Ranking Overrides (`3/12` succeeded cases -> `TOP-3: dependency_timeout`)**
   - **`INC-0005` (`db_connection_pool_exhaustion` -> `dependency_timeout`)**: Telemetry includes downstream `[error] checkout-service: upstream payment-service timeout` alongside `checkout-service` and `payment-service` `latency_ms` spikes (`>3,000ms`), which overlap strongly with `dependency_timeout` symptoms. Ablation C shows `gemini-3.1-flash-lite` assigned highest raw `modelScore` to the true fault (`12/12` non-failed cases), but `rankingScore` ranked `dependency_timeout` #1 (truth #2).
   - **`INC-0017` (`memory_leak` -> `dependency_timeout`)** and **`INC-0021` (`memory_leak` -> `dependency_timeout`)**: Both incidents exhibit downstream `checkout-service: upstream payment-service connection refused` and `checkout API latency elevated` (`~938ms`) as `payment-service` approaches OOM. Even with IDF retrieval (and on mock embeddings for `INC-0017`), `dependency_timeout` scores closely in document similarity alongside `memory_leak`. *Inferred from `pipeline.ts` scoring structure (since `evaluation-report.json` stores `predictedTop3` without full per-candidate diagnostic arrays)*: when `gemini-3.1-flash-lite` emitted `dependency_timeout` with high verifier confirmation / `DOC` + `INC` coverage, its weighted `rankingScore` exceeded `memory_leak` despite `memory_leak` having the higher raw `modelScore` (`gemini-2.5-flash`, by contrast, ranked `memory_leak` #1 on both `INC-0017` and `INC-0021`).
   - **Improvement note**: **`INC-0044` (`worker_backlog`)**, which failed Top-1 BEFORE on `gemini-3.1-flash-lite` (`TOP-3: dependency_timeout`), now passes (`PASS: worker_backlog`).

3. **Why Non-Retrieval Cited/Catalog Recall Peaks at `62.5%` (and Non-Failed `gemini-3.1-flash-lite` Cited Recall Is `80.6%`)**
   - Pointwise `METRIC-*` entries serialize as `<service> <metric> = <value> at <timestamp>`, without slope or baseline change phrasing. Consequently, 6 of the 8 fault types—covering `12/16` test cases (`db_slow_query`, `memory_leak`, `dependency_timeout`, `cpu_spike`, `worker_backlog`, `bad_config_deploy`)—have one point-matchable tag (`LOG-*`) and one trend/compound tag (`query_duration_spike`, `memory_climb`, `retry_storm`, `downstream_latency_growth`, `processing_delay_growth`, `error_rate_step_change`) that only matches inside the fault's `DOC-*` runbook (`0.5` credit per incident without runbook citation = `6.0 / 16` missing = exact **`62.5%`** ceiling observed on both `heuristic-baseline` and Ablation A `withoutRetrieval`).
   - When `gemini-3.1-flash-lite` failed 4 cases (`0%`) and misranked 3 cases (`INC-0005`, `INC-0017`, `INC-0021`) to `dependency_timeout`—causing those top predictions not to cite the true `memory_leak` runbook, or citing fewer matching tags overall—`citedEvidenceRecall` landed at `60.4%` (`80.6%` on the 12 succeeded cases vs `100.0%` on `gemini-2.5-flash`).

---

## 4. Known Edge Cases & Limitations

1. **Unconstrained JSON Schema Wrapper Parsing (`gemini-provider.ts`)**: `callGenerateContent` passes `responseMimeType: "application/json"` without a `responseSchema`. Small/lite models can emit bare arrays (`[{...}]` / `["..."]`) that fail Zod object parsing (`25.0%` failure rate on `gemini-3.1-flash-lite`). Enforcing `responseSchema` (or unwrapping arrays safely before schema validation) is needed for production reliability on lite models.
2. **Trend/Rate Semantics Missing from Pointwise `METRIC-*` Catalog Rows**: Because `METRIC-*` entries only emit single raw sample values, `heuristic-baseline` and no-retrieval ablations cannot match trend tags like `memory_climb` or `error_rate_step_change` via metrics (`62.5%` recall ceiling), coupling `evidenceRecallAt5` and `citedEvidenceRecall` on those fault types to runbook `DOC-*` inclusion/citation.
3. **Catalog Valuation Scope (`evidenceRecallAt5` vs Top-K Retrieval)**: `evidenceRecallAt5` evaluates tag coverage over the full `evidenceCatalog` (where `selectLogEvidence` and `selectMetricEvidence` attach 40 log + 40 metric items unconditionally), whereas `runAblationD` measures retrieval in isolation across `{ docType: "runbook" }`. Within the full pipeline (`retrieveHybrid(..., topKDocuments = 5)` across all 11 docs including `service_description`), generic `service-payment-service` docs can still outrank `worker_backlog` or `bad_config_deploy` at rank 1 under lexical/mock embeddings, though the true runbook remains within top-5 (`100%` top-5 hit rate).
4. **Cascade Overlap & Shared Downstream Services**: `db_connection_pool_exhaustion`, `memory_leak`, and `dependency_timeout` share `payment-service -> checkout-service` symptoms, and heuristic counting achieves only `25.0%` Top-1 (`37.5%` tie rate) because topology shares services across distinct faults (`inventory-service` for both `cpu_spike` and `redis_unavailable`; `payment-service` for three faults).
5. **Stationary Early-Window Assumption & Small Test Sample (`n=16`)**: `MIN_ANOMALY_SERIES_POINTS` baseline deviation assumes anomalies arise after the first ~quarter of samples (short bursts or pre-existing saturation from `t=0` would normalize against the fault itself), and `n=16` (`2` test incidents per fault type) means a single incident flip shifts Top-1 accuracy by `6.25%`. Also, free-tier API retries inflated P95 latency (`59.7s–77.9s` vs `~3.4s–8.1s` unthrottled).
