-- Bind the deployment to one owner and stamp sessions with that owner.

alter table engine_runtime add column if not exists owner_sub text;
alter table engine_runtime add column if not exists owner_user_id integer;

alter table trading_sessions add column if not exists owner_sub text;

create index if not exists trading_sessions_owner_active
  on trading_sessions (owner_sub, is_active);
