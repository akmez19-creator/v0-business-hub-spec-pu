-- Routes follow the RTE code prefix, not the district.
-- The owner's stop codes already name the run: SOU01..SOU88 is ONE South run for Kheyur
-- (Midlands -> Grand Port -> Savanne -> Grand Bassin); the district seed had cut it into three.
-- Same for WES / VAC (Moon), ALB (JEFFREY), CUR (Thierry). EBE and EAS are shared by two
-- contractors in contiguous stop blocks, so each block becomes its own numbered route.
-- Orders are untouched: who delivers is still decided region by region.

create or replace function _route_named(p_name text) returns uuid language plpgsql as $$
declare v_id uuid;
begin
  select id into v_id from delivery_routes where lower(name) = lower(p_name) limit 1;
  if v_id is null then
    insert into delivery_routes (name, sort_order, is_active)
    select p_name, coalesce(max(sort_order), 0) + 1, true from delivery_routes
    returning id into v_id;
  else
    update delivery_routes set is_active = true, updated_at = now() where id = v_id;
  end if;
  return v_id;
end $$;

-- Single-contractor prefixes: one route each.
update localities set route_id = _route_named('SOUTH')    where is_active and route_code ~* '^SOU';
update localities set route_id = _route_named('WEST')     where is_active and route_code ~* '^WES';
update localities set route_id = _route_named('VACOAS')   where is_active and route_code ~* '^VAC';
update localities set route_id = _route_named('ALBION')   where is_active and route_code ~* '^ALB';
update localities set route_id = _route_named('CUREPIPE') where is_active and route_code ~* '^CUR';

-- Shared prefixes: split on the stop blocks the codes already show.
update localities set route_id = _route_named('EBENE - 1')
 where is_active and route_code ~* '^EBE' and substring(route_code from '[0-9.]+')::numeric <= 11;   -- MUNSAH  EBE01-11
update localities set route_id = _route_named('EBENE - 2')
 where is_active and route_code ~* '^EBE' and substring(route_code from '[0-9.]+')::numeric >= 16;   -- JEFFREY EBE16-24

-- EAS001-012 (Wooton .. Pont Fer) were parked with the EBE block by the district seed.
-- The owner has already built EAST - 1 and EAST - 2 by hand; those are left exactly as they are.
update localities set route_id = _route_named('EAST - 3')
 where is_active and route_code ~* '^EAS' and substring(route_code from '[0-9.]+')::numeric <= 12;

-- Retire the district-seed routes that are now empty. Named explicitly so a route the
-- owner created and has not filled yet is never touched.
update delivery_routes r
   set is_active = false, updated_at = now()
 where r.is_active
   and r.name in ('Grand Port', 'Savanne', 'Plaines Wilhems – Kheyur',
                  'Plaines Wilhems – Moon', 'Riviere Noire – Moon',
                  'Riviere Noire – JEFFREY', 'Port Louis – JEFFREY', 'Plaines Wilhems – JEFFREY',
                  'Plaines Wilhems – Thierry', 'Plaines Wilhems – MUNSAH')
   and not exists (select 1 from localities l where l.route_id = r.id and l.is_active);

drop function _route_named(text);
