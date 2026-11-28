-- Applied to the live database on 8 Oct 2026 (supabase migration
-- inbox_reply_audit_fixes). Kept here so the schema is visible in the repo.
--
-- One row per plan action v0 has built ("plan:<report id>:<action index>",
-- see SHIPPED_FIXES in lib/inbox/reply-audit-fixes.ts). Written the first time
-- a publish carrying the fix serves the AI vs Agents page, after the sends the
-- action covers (up to live_at) were marked solved as of live_at - so "solved"
-- means "from the moment the fix went live", and later sends with the same
-- cause count as new scenarios. Service role only, like inbox_reply_audits.
create table if not exists public.inbox_reply_audit_fixes (
  ref text primary key,
  live_at timestamptz not null,
  note text not null,
  marked integer not null default 0,
  reopened integer not null default 0,
  applied_at timestamptz not null default now()
);

alter table public.inbox_reply_audit_fixes enable row level security;
