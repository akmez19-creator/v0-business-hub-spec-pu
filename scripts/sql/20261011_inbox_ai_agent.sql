-- AI Agent (11 Oct 2026): the AI presses Draft and Send itself, under its own
-- account ("AI Agent", role marketing_agent), through the same HTTP routes the
-- composer calls. These tables hold its configuration and its ledger; the sends
-- themselves land in inbox_reply_audits / deliveries / agent_activity_events
-- exactly like a human agent's, because the routes write them.
--
-- RLS is enabled with no policies: every reader and writer is server-side code
-- using the service role (lib/inbox-ai-agent/store.ts).

create table if not exists public.inbox_ai_agent_config (
  business text primary key,
  mode text not null default 'off' check (mode in ('off', 'watch', 'live')),
  channels jsonb not null default '{"messenger": true, "whatsapp": true, "comment": true}'::jsonb,
  orders boolean not null default false,
  max_per_hour integer not null default 60 check (max_per_hour between 1 and 1000),
  max_per_day integer not null default 400 check (max_per_day between 1 and 10000),
  hands_off_minutes integer not null default 10 check (hands_off_minutes between 0 and 240),
  killed_at timestamptz,
  killed_by uuid,
  updated_by uuid,
  updated_at timestamptz not null default now()
);

-- One row per customer message the AI looked at. The unique key is the claim:
-- two overlapping passes (cron + webhook wake) cannot both act on one message.
create table if not exists public.inbox_ai_agent_actions (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  decided_at timestamptz,
  business text not null,
  channel text not null check (channel in ('messenger', 'whatsapp', 'comment')),
  thread_key text not null,
  customer_name text,
  inbound_message_id text not null,
  inbound_at timestamptz,
  customer_text text,
  decision text not null default 'pending' check (decision in ('pending', 'sent', 'held', 'watched', 'failed')),
  reason text,
  reason_detail text,
  reply_text text,
  assist jsonb,
  "order" jsonb,
  delivery_id text,
  provider_message_id text,
  audit_id bigint,
  followup jsonb,
  flagged_at timestamptz,
  flagged_by uuid,
  flag_note text,
  unique (thread_key, inbound_message_id)
);
create index if not exists inbox_ai_agent_actions_created_idx on public.inbox_ai_agent_actions (created_at desc);
create index if not exists inbox_ai_agent_actions_thread_idx on public.inbox_ai_agent_actions (thread_key, created_at desc);
create index if not exists inbox_ai_agent_actions_business_decision_idx on public.inbox_ai_agent_actions (business, decision, created_at desc);

-- A thread an agent took away from the AI ("Wrong" on the page, or pause from the inbox).
create table if not exists public.inbox_ai_agent_thread_controls (
  thread_key text primary key,
  paused boolean not null default true,
  paused_by uuid,
  paused_at timestamptz not null default now(),
  note text
);

-- Heartbeat from the inbox while a human has a thread open and the tab visible.
create table if not exists public.inbox_ai_agent_presence (
  thread_key text primary key,
  user_id uuid not null,
  seen_at timestamptz not null default now()
);

-- One row per pass, so the page can show "last pass 12 s ago" and the pass error.
create table if not exists public.inbox_ai_agent_runs (
  id bigint generated always as identity primary key,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  trigger text not null default 'cron',
  summary jsonb,
  error text
);
create index if not exists inbox_ai_agent_runs_started_idx on public.inbox_ai_agent_runs (started_at desc);

alter table public.inbox_ai_agent_config enable row level security;
alter table public.inbox_ai_agent_actions enable row level security;
alter table public.inbox_ai_agent_thread_controls enable row level security;
alter table public.inbox_ai_agent_presence enable row level security;
alter table public.inbox_ai_agent_runs enable row level security;

insert into public.inbox_ai_agent_config (business) values ('MBM'), ('DBM')
on conflict (business) do nothing;
