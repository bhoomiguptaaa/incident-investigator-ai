# External Dataset Sample Fixture

This folder is a small **format fixture** for the external dataset adapter
(`lib/evaluation/external-dataset.ts`). It shows the CSV and JSON layouts the
adapter accepts. It is **not** a real RCAEval/LogHub benchmark, and its
incidents must not be used to claim benchmark accuracy.

Layout examples:

- `pool-exhaustion-incident/` — RCAEval/LogHub-style folder with `metadata.json`,
  `logs.csv`, and `metrics.csv`.
- `redis-outage-incident/` — single JSON bundle with metadata plus `logs` and
  `metrics` arrays.

Column aliases accepted for CSV files include `timestamp`/`time`, `service`/`component`,
`level`/`severity`, `message`/`template`, `metric`/`metric_name`, and `value`.
Malformed rows are skipped and reported by the adapter.
