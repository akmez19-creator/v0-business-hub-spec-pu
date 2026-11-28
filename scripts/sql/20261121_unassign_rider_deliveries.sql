begin;

alter table public.deliveries add column if not exists manual_unassigned_on date;

create or replace function public.unassign_rider_deliveries(
  p_date date, p_rider uuid, p_actor uuid, p_expected_ids uuid[] default null
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_ids uuid[];
  v_kept integer;
  v_released integer;
  v_now timestamptz := now();
begin
  if p_date is null or p_date < (v_now at time zone 'Indian/Mauritius')::date then
    raise exception 'Closed days cannot be changed.';
  end if;
  if not exists (select 1 from public.profiles where id = p_actor and role in ('admin', 'manager', 'storekeeper')) then
    raise exception 'Not allowed.' using errcode = '42501';
  end if;

  with open_orders as materialized (
    select d.id, d.stock_out, d.picked_up_at, d.van_qty, d.replacement_from_van, d.reschedule_stock_mode
    from public.deliveries d
    where d.active_date = p_date and d.rider_id = p_rider and d.status in ('pending', 'assigned')
    order by d.id
    for update
  ), eligibility as (
    select d.id, (
      d.stock_out is not true and d.picked_up_at is null and d.van_qty = 0
      and not d.replacement_from_van and d.reschedule_stock_mode is distinct from 'from_van'
      and not exists (
        select 1 from public.rider_sheet_issues s
        where s.sheet_date = p_date and s.orders @> jsonb_build_array(jsonb_build_object('id', d.id))
      )
    ) as can_release
    from open_orders d
  )
  select coalesce(array_agg(id order by id) filter (where can_release), '{}'::uuid[]),
         count(*) filter (where not can_release)
  into v_ids, v_kept
  from eligibility;

  if p_expected_ids is null then
    return jsonb_build_object('ids', v_ids, 'kept', v_kept);
  end if;
  if v_ids <> p_expected_ids then
    return jsonb_build_object('changed', true);
  end if;

  with released as (
    update public.deliveries
    set rider_id = null, contractor_id = null, status = 'pending',
        assigned_at = null, assigned_by = null, manual_unassigned_on = p_date,
        status_updated_at = v_now, updated_at = v_now
    where id = any(v_ids)
    returning id
  )
  insert into public.delivery_change_log (delivery_id, changed_by, field, old_value, new_value, reason)
  select id, p_actor, 'rider_id', p_rider::text, null, 'Bulk unassign on ' || p_date::text
  from released;
  get diagnostics v_released = row_count;

  return jsonb_build_object('released', v_released, 'kept', v_kept);
end;
$$;

revoke all on function public.unassign_rider_deliveries(date, uuid, uuid, uuid[]) from public, anon, authenticated;
grant execute on function public.unassign_rider_deliveries(date, uuid, uuid, uuid[]) to service_role;

commit;
