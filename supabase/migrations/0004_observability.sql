create table if not exists investigation_metrics (
  id text primary key,
  incident_id text not null,
  model text not null,
  resolved_model_version text,
  latency_ms integer not null,
  prompt_tokens integer not null default 0,
  completion_tokens integer not null default 0,
  thinking_tokens integer not null default 0,
  total_tokens integer not null default 0,
  estimated_cost_usd double precision not null default 0,
  status text not null check (status in ('succeeded','failed')),
  error text,
  created_at timestamptz not null default now()
);
create index if not exists investigation_metrics_created_idx on investigation_metrics(created_at desc);
create index if not exists investigation_metrics_incident_idx on investigation_metrics(incident_id);

-- See 0001_init.sql: server-side service role access only, so no RLS policies.
alter table investigation_metrics enable row level security;
