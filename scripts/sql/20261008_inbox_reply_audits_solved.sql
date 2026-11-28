-- Applied to the live database on 8 Oct 2026 (supabase migration
-- inbox_reply_audits_solved). Kept here so the schema is visible in the repo.
--
-- A corrected send the owner has dealt with: the system change behind it is
-- made, so the row no longer counts as open and the next advice plan skips it.
-- Set from the "Mark solved" control on the AI vs Agents page (admin/manager).
alter table public.inbox_reply_audits
  add column if not exists solved_at timestamptz,
  add column if not exists solved_by uuid,
  add column if not exists solved_note text;

create index if not exists inbox_reply_audits_open_idx
  on public.inbox_reply_audits (created_at desc) where solved_at is null;
