-- Learned address -> locality knowledge for the inbox AI.
--  manual     : a phrase the team taught ("reunion maurel" -> Petit Raffray)
--  correction : a booked order whose locality a rider/staff changed; `phrase`
--               keeps the order's address text so the same words resolve right next time.
create table if not exists public.locality_hints (
  id uuid primary key default gen_random_uuid(),
  phrase text not null,
  locality text not null,
  wrong_locality text,
  source text not null default 'manual' check (source in ('manual', 'correction')),
  delivery_id uuid,
  created_by uuid,
  hits integer not null default 0,
  last_hit_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists locality_hints_locality_idx on public.locality_hints (locality);
create unique index if not exists locality_hints_manual_phrase_idx on public.locality_hints (lower(phrase)) where source = 'manual';

alter table public.locality_hints enable row level security;
drop policy if exists "locality_hints_read" on public.locality_hints;
create policy "locality_hints_read" on public.locality_hints for select to authenticated using (true);

-- Every locality change on a booked order teaches the resolver, whichever
-- screen made it (extension PATCH, dashboard, rider app). Only orders that
-- carry an address text are worth learning from.
create or replace function public.learn_locality_correction() returns trigger
language plpgsql security definer set search_path = public as $$
declare addr text;
begin
  if new.locality is null or old.locality is null or new.locality = old.locality then return new; end if;
  addr := trim(coalesce(new.notes, '') || ' ' || coalesce(new.delivery_notes, ''));
  if length(addr) < 6 then return new; end if;
  insert into public.locality_hints (phrase, locality, wrong_locality, source, delivery_id)
  values (left(addr, 400), new.locality, old.locality, 'correction', new.id);
  return new;
end $$;

drop trigger if exists deliveries_learn_locality on public.deliveries;
create trigger deliveries_learn_locality
  after update of locality on public.deliveries
  for each row execute function public.learn_locality_correction();

-- First lessons, from the riders' complaints (16-18 Oct).
insert into public.locality_hints (phrase, locality, wrong_locality, source) values
  ('reunion maurel', 'Petit Raffray', 'Reunion', 'manual'),
  ('reunion moral', 'Petit Raffray', 'Reunion', 'manual'),
  ('riverside phoenix', 'Phoenix', 'Riverside', 'manual'),
  ('riverside lane', 'Pamplemousses', 'Riverside', 'manual'),
  ('riverside rd mon gout', 'Mon Gout', 'Riverside', 'manual'),
  ('reunion road sadally', 'Vacoas', 'Reunion', 'manual')
on conflict do nothing;
