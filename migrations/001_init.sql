-- SolTape persistent schema. Additive only.

create table if not exists engine_runtime (
  id smallint primary key default 1 check (id = 1),
  running boolean not null default true,
  trading_mode text not null default 'paper' check (trading_mode in ('paper', 'live')),
  emergency_stop boolean not null default false,
  emergency_reason text,
  worker_id text,
  heartbeat_at timestamptz,
  last_tick_at timestamptz,
  last_tick_id bigint not null default 0,
  last_candidate_symbol text,
  last_core_score numeric,
  last_core_action text,
  last_votes jsonb not null default '{}'::jsonb,
  started_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

insert into engine_runtime (id) values (1)
on conflict (id) do nothing;

create table if not exists risk_limits (
  id smallint primary key default 1 check (id = 1),
  max_trade_usd numeric not null default 90,
  max_daily_loss_usd numeric not null default 80,
  max_daily_trades integer not null default 48,
  max_open_positions integer not null default 4,
  min_cash_usd numeric not null default 25,
  max_position_pct numeric not null default 25,
  live_max_trade_sol numeric not null default 0.05,
  live_max_daily_sol numeric not null default 0.25,
  updated_at timestamptz not null default now()
);

insert into risk_limits (id) values (1)
on conflict (id) do nothing;

create table if not exists trading_sessions (
  id uuid primary key,
  starting_capital_usd numeric not null,
  cash_usd numeric not null,
  started_at timestamptz not null default now(),
  total_signals bigint not null default 0,
  wins integer not null default 0,
  losses integer not null default 0,
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);

create unique index if not exists trading_sessions_one_active
  on trading_sessions (is_active)
  where is_active = true;

create table if not exists agent_configs (
  session_id uuid not null references trading_sessions(id),
  agent_id text not null,
  label text not null,
  role text not null,
  description text not null,
  color text not null,
  enabled boolean not null default true,
  weight numeric not null default 1,
  threshold numeric not null default 55,
  primary key (session_id, agent_id)
);

create table if not exists core_config (
  session_id uuid primary key references trading_sessions(id),
  fusion_threshold numeric not null default 64,
  trade_size_pct numeric not null default 18,
  max_open_positions integer not null default 4,
  stop_loss_pct numeric not null default 12,
  trailing_stop_pct numeric not null default 10,
  take_profit_pct numeric not null default 38,
  slippage_bps integer not null default 150,
  jito_tip_sol numeric not null default 0.0012,
  min_liquidity_usd numeric not null default 15000,
  ai_scoring_enabled boolean not null default true,
  ai_veto_enabled boolean not null default true
);

create table if not exists positions (
  id text primary key,
  session_id uuid not null references trading_sessions(id),
  mint text not null,
  symbol text not null,
  token jsonb not null,
  entry_price numeric not null,
  current_price numeric not null,
  peak_price numeric not null,
  qty numeric not null,
  cost_usd numeric not null,
  fees_usd numeric not null default 0,
  opened_at timestamptz not null default now(),
  closed_at timestamptz,
  venue text not null,
  agent_votes jsonb not null default '{}'::jsonb,
  fusion_score numeric not null default 0,
  ai_score jsonb,
  reason text not null default '',
  mode text not null default 'paper' check (mode in ('paper', 'live')),
  tx_signature text
);

create unique index if not exists positions_one_open_mint
  on positions (session_id, mint)
  where closed_at is null;

create index if not exists positions_session_open
  on positions (session_id, closed_at);

create table if not exists trade_intents (
  id uuid primary key,
  idempotency_key text not null unique,
  session_id uuid not null references trading_sessions(id),
  mint text not null,
  symbol text not null,
  side text not null check (side in ('BUY', 'SELL')),
  mode text not null check (mode in ('paper', 'live')),
  status text not null default 'pending' check (status in ('pending', 'submitted', 'filled', 'failed', 'cancelled')),
  notional_usd numeric,
  qty numeric,
  price_usd numeric,
  tx_signature text,
  error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists trade_intents_session_created
  on trade_intents (session_id, created_at desc);

create table if not exists trades (
  id text primary key,
  session_id uuid not null references trading_sessions(id),
  intent_id uuid references trade_intents(id),
  side text not null check (side in ('BUY', 'SELL')),
  symbol text not null,
  name text not null,
  mint text not null,
  pair_url text not null default '',
  venue text not null,
  executed_at timestamptz not null default now(),
  price_usd numeric not null,
  qty numeric not null,
  notional_usd numeric not null,
  pnl_usd numeric,
  pnl_pct numeric,
  fees_usd numeric not null default 0,
  slippage_bps integer not null default 0,
  jito_tip_sol numeric not null default 0,
  gate_latency_ms numeric not null default 0,
  fusion_score numeric not null default 0,
  agent_votes jsonb not null default '{}'::jsonb,
  ai_score jsonb,
  summary text not null default '',
  exit_reason text,
  mode text not null default 'paper' check (mode in ('paper', 'live')),
  tx_signature text
);

create unique index if not exists trades_intent_unique
  on trades (intent_id)
  where intent_id is not null;

create index if not exists trades_session_executed
  on trades (session_id, executed_at desc);

create table if not exists equity_points (
  id bigserial primary key,
  session_id uuid not null references trading_sessions(id),
  recorded_at timestamptz not null default now(),
  value_usd numeric not null,
  put_in_usd numeric not null
);

create index if not exists equity_points_session_recorded
  on equity_points (session_id, recorded_at desc);

create table if not exists ai_scores (
  session_id uuid not null references trading_sessions(id),
  mint text not null,
  symbol text not null,
  risk_modifier numeric not null,
  conviction integer not null,
  verdict text not null,
  reasoning text not null default '',
  key_risk text not null default '',
  latency_ms integer not null default 0,
  scored_at timestamptz not null default now(),
  primary key (session_id, mint)
);

create table if not exists cooldowns (
  session_id uuid not null references trading_sessions(id),
  mint text not null,
  until_at timestamptz not null,
  primary key (session_id, mint)
);

create table if not exists application_logs (
  id bigserial primary key,
  logged_at timestamptz not null default now(),
  level text not null check (level in ('debug', 'info', 'warn', 'error')),
  source text not null,
  message text not null,
  context jsonb not null default '{}'::jsonb
);

create index if not exists application_logs_logged_at
  on application_logs (logged_at desc);

create table if not exists journal_events (
  id bigserial primary key,
  session_id uuid references trading_sessions(id),
  event_type text not null,
  payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists journal_events_created
  on journal_events (created_at desc);

create table if not exists market_tape (
  id smallint primary key default 1 check (id = 1),
  tokens jsonb not null default '[]'::jsonb,
  source text not null default '',
  fetched_at timestamptz,
  latency_ms integer not null default 0,
  stale boolean not null default false,
  warning text
);

insert into market_tape (id) values (1)
on conflict (id) do nothing;
