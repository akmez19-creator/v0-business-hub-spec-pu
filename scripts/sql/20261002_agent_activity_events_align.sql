-- Align public.agent_activity_events with lib/agent-activity.ts.
--
-- The table was created from an earlier draft (ref / at / 3 kinds). The code that
-- shipped writes thread_key / detail / created_at and five kinds, so every insert
-- failed on "column thread_key does not exist" and was swallowed by the recorder's
-- try/catch: 0 rows in production, and the Entry Activity attendance has been judged
-- on orders alone. The table is empty, so renaming in place is safe. Idempotent.

do $$
begin
  if exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'agent_activity_events' and column_name = 'at')
     and not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'agent_activity_events' and column_name = 'created_at') then
    alter table public.agent_activity_events rename column at to created_at;
  end if;
  if exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'agent_activity_events' and column_name = 'ref')
     and not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'agent_activity_events' and column_name = 'thread_key') then
    alter table public.agent_activity_events rename column ref to thread_key;
  end if;
end $$;

alter table public.agent_activity_events add column if not exists detail text;
alter table public.agent_activity_events alter column created_at set default now();

-- Replace the 3-kind check with the five kinds the recorders write.
alter table public.agent_activity_events drop constraint if exists agent_activity_events_kind_check;
alter table public.agent_activity_events
  add constraint agent_activity_events_kind_check
  check (kind in ('inbox_reply', 'inbox_open', 'inbox_star', 'inbox_unstar', 'order_change'));

drop index if exists public.agent_activity_events_user_at;
create index if not exists agent_activity_events_user_created_at on public.agent_activity_events (user_id, created_at);
create index if not exists agent_activity_events_created_at on public.agent_activity_events (created_at);
