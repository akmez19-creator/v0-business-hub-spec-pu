-- Applied to the live database on 8 Oct 2026 (supabase migration
-- inbox_reply_audits_solved_ref). Kept here so the schema is visible in the repo.
--
-- What marked the send solved: "plan:<report id>:<action index>" when the owner
-- solved a whole plan action (every send its review groups cover), null when it
-- was marked on the card. "Reopen" on the action resets exactly these rows.
alter table public.inbox_reply_audits
  add column if not exists solved_ref text;

create index if not exists inbox_reply_audits_solved_ref_idx
  on public.inbox_reply_audits (solved_ref) where solved_ref is not null;
