-- Named routes: a route is a named group of regions ("Savanne", "Grand Port").
-- From the name alone a rider knows which run he is doing. A route is a label
-- over regions; the resolver stays region-keyed, so nothing downstream changes.

create table if not exists public.delivery_routes (
  id          uuid primary key default gen_random_uuid(),
  name        text not null,
  sort_order  integer not null default 0,
  is_active   boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create unique index if not exists delivery_routes_name_key on public.delivery_routes (lower(name));

alter table public.localities add column if not exists route_id uuid references public.delivery_routes(id) on delete set null;
create index if not exists localities_route_id_idx on public.localities (route_id);

alter table public.delivery_routes enable row level security;
drop policy if exists delivery_routes_read on public.delivery_routes;
create policy delivery_routes_read on public.delivery_routes for select to authenticated using (true);

-- Seed: name the groups that already exist. One route per contractor x district
-- over the regions each contractor covers today. A district with a single
-- contractor is simply the district name; a shared district carries the
-- contractor name so the two halves stay apart. Owners rename afterwards.
-- Idempotent: existing names are kept, already-routed regions are left alone.
with g as (
  select l.contractor_id, coalesce(l.district, 'No district') as district, c.name as contractor_name
  from public.localities l
  join public.contractors c on c.id = l.contractor_id
  where l.is_active and l.contractor_id is not null
  group by 1, 2, 3
), named as (
  select g.*,
         case when count(*) over (partition by g.district) = 1
              then g.district
              else g.district || ' – ' || g.contractor_name end as route_name
  from g
)
insert into public.delivery_routes (name, sort_order)
select n.route_name, row_number() over (order by n.route_name)
from named n
where not exists (select 1 from public.delivery_routes r where lower(r.name) = lower(n.route_name));

with g as (
  select l.contractor_id, coalesce(l.district, 'No district') as district, c.name as contractor_name
  from public.localities l
  join public.contractors c on c.id = l.contractor_id
  where l.is_active and l.contractor_id is not null
  group by 1, 2, 3
), named as (
  select g.*,
         case when count(*) over (partition by g.district) = 1
              then g.district
              else g.district || ' – ' || g.contractor_name end as route_name
  from g
)
update public.localities l
set route_id = r.id
from named n
join public.delivery_routes r on lower(r.name) = lower(n.route_name)
where l.route_id is null
  and l.is_active
  and l.contractor_id = n.contractor_id
  and coalesce(l.district, 'No district') = n.district;
