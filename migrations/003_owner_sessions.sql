-- Owner control sessions for the public dashboard. Additive only.

alter table engine_runtime add column if not exists session_secret text;

create table if not exists owner_sessions (
  token_hash text primary key,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);

create index if not exists owner_sessions_expires
  on owner_sessions (expires_at);
