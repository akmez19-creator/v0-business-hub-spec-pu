-- Inbox "To call" list: a WhatsApp lead who showed interest, got our last
-- message 24 h+ ago and never answered cannot be messaged any more (Meta
-- #131047), so an agent phones. One row per thread holds the call outcome;
-- the brief is the AI's two-line summary of the chat, cached per last message.

create table if not exists public.inbox_call_outcomes (
  thread_key text primary key,
  outcome text not null check (outcome in ('ordered', 'callback', 'no-answer', 'not-interested', 'wrong-number')),
  note text,
  attempts integer not null default 1,
  called_at timestamptz not null default now(),
  called_by text,
  called_by_name text,
  -- "No answer" is retried the next day; "call back later" at the time agreed.
  retry_at timestamptz
);
comment on table public.inbox_call_outcomes is 'Outcome of the phone call an agent made to a silent WhatsApp lead (inbox To call list); effective until the customer writes again';

alter table public.inbox_call_outcomes enable row level security;
drop policy if exists "inbox calls: authenticated read" on public.inbox_call_outcomes;
create policy "inbox calls: authenticated read" on public.inbox_call_outcomes for select to authenticated using (true);
drop policy if exists "inbox calls: authenticated write" on public.inbox_call_outcomes;
create policy "inbox calls: authenticated write" on public.inbox_call_outcomes for all to authenticated using (true) with check (true);

create table if not exists public.inbox_call_briefs (
  thread_key text primary key,
  brief text not null,
  product text,
  intent text,
  last_message_at timestamptz,
  generated_at timestamptz not null default now()
);
comment on table public.inbox_call_briefs is 'AI two-line brief of a silent lead for the agent who phones; regenerated when a newer message exists';

alter table public.inbox_call_briefs enable row level security;
drop policy if exists "inbox briefs: authenticated read" on public.inbox_call_briefs;
create policy "inbox briefs: authenticated read" on public.inbox_call_briefs for select to authenticated using (true);
drop policy if exists "inbox briefs: authenticated write" on public.inbox_call_briefs;
create policy "inbox briefs: authenticated write" on public.inbox_call_briefs for all to authenticated using (true) with check (true);
