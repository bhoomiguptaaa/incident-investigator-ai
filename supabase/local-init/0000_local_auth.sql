-- Local docker-compose only: the pgvector/pgvector image is plain Postgres,
-- which has no Supabase `auth` schema. supabase/migrations/0003_auth.sql adds
-- a foreign key to auth.users, so this shim creates the minimum shape that
-- migration needs before the migrations run (see docker-compose.yml).
create schema if not exists auth;

create table if not exists auth.users (
  id uuid primary key default gen_random_uuid(),
  email text,
  created_at timestamptz not null default now()
);
