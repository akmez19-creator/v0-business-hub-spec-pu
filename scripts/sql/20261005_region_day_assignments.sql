-- Region -> contractor for ONE delivery day.
--
-- The standing allocation stays where it always was: localities.contractor_id.
-- A row here is the exception for that date only ("Flacq goes to Kheyur on
-- Tuesday"); no row means the standing contractor. Written by
-- lib/allocation-actions.ts (service role), read at order creation by
-- lib/allocation/resolve.ts. The contractor is his own rider, so a day
-- assignment never names a rider - he sub-allocates on his own dashboard.
-- Idempotent.

create table if not exists public.region_day_assignments (
  id uuid primary key default gen_random_uuid(),
  place_date date not null,
  locality_id uuid not null references public.localities(id) on delete cascade,
  contractor_id uuid not null references public.contractors(id) on delete cascade,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (place_date, locality_id)
);

create index if not exists region_day_assignments_date_idx
  on public.region_day_assignments (place_date);
create index if not exists region_day_assignments_contractor_idx
  on public.region_day_assignments (contractor_id, place_date);

-- Order creation runs under the agent's own session (extension token / cookie),
-- so authenticated users must be able to READ the exceptions or a day move
-- would silently not apply to new orders. Writes go through the service role.
alter table public.region_day_assignments enable row level security;
drop policy if exists region_day_assignments_read on public.region_day_assignments;
create policy region_day_assignments_read
  on public.region_day_assignments for select
  to authenticated using (true);
