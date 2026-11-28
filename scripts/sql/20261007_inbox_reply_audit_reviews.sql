-- Applied to the live database on 7 Oct 2026 (supabase migration
-- inbox_reply_audit_reviews). Kept here so the schema is visible in the repo.
--
-- The AI's reading of each audited send: why the agent stepped in and what
-- to change in the system so the next one goes out as-is. Filled on demand
-- from the AI vs Agents page, never at send time.
alter table public.inbox_reply_audits
  add column if not exists review jsonb,
  add column if not exists reviewed_at timestamptz;

create index if not exists inbox_reply_audits_unreviewed_idx
  on public.inbox_reply_audits (created_at desc) where reviewed_at is null;

-- One prioritised action plan per generation, over the reviews of a period.
create table if not exists public.inbox_reply_audit_reports (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  created_by uuid not null,
  from_at timestamptz not null,
  to_at timestamptz not null,
  agent_id uuid,
  rows_total integer not null,
  rows_reviewed integer not null,
  model text not null,
  report jsonb not null
);

create index if not exists inbox_reply_audit_reports_created_idx on public.inbox_reply_audit_reports (created_at desc);

alter table public.inbox_reply_audit_reports enable row level security;
-- No policies on purpose: service role only, like inbox_reply_audits.
