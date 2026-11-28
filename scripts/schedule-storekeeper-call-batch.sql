create or replace function public.schedule_storekeeper_call_batch(p_actor uuid, p_day date, p_already_called boolean, p_orders jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  staff_name text;
  today date := (now() at time zone 'Indian/Mauritius')::date;
  item record;
  booking public.deliveries%rowtype;
  previous public.order_confirmation_calls%rowtype;
  recorded_at timestamptz;
  processed integer := 0;
  moved integer := 0;
  to_call integer := 0;
  reason text;
begin
  select coalesce(nullif(btrim(p.name), ''), 'Storekeeper') into staff_name
  from public.profiles p join auth.users u on u.id = p.id
  where p.id = p_actor and p.role in ('storekeeper', 'admin', 'manager')
    and (p.approved is true or p.role = 'admin') and lower(u.email) is distinct from 'ai-agent@akmez.system';
  if staff_name is null then return jsonb_build_object('error', 'Only approved Store Ops staff can schedule orders.'); end if;
  if p_day is null or p_day < today or extract(isodow from p_day) = 7 or exists (
    select 1 from public.extension_settings s cross join lateral jsonb_array_elements(s.holidays) h
    where s.id = 1 and nullif(h->>'start', '') is not null
      and to_char(p_day, 'YYYY-MM-DD') between h->>'start' and coalesce(nullif(h->>'end', ''), h->>'start')
  ) then return jsonb_build_object('error', 'Pick an upcoming working delivery day.'); end if;
  if p_already_called is null or jsonb_typeof(p_orders) is distinct from 'array' then
    return jsonb_build_object('error', 'Select orders to schedule.');
  end if;
  if jsonb_array_length(p_orders) not between 1 and 1000 then
    return jsonb_build_object('error', 'Select between 1 and 1,000 orders per batch.');
  end if;

  for item in select distinct on (id) id, day, updated_at, call_at, call_outcome
    from jsonb_to_recordset(p_orders) as x(id uuid, day date, updated_at timestamptz, call_at timestamptz, call_outcome text)
    order by id
  loop
    select * into booking from public.deliveries where id = item.id for update;
    if not found or booking.status is null or booking.status not in ('pending','assigned')
      or booking.active_date is null or booking.active_date < greatest(today - 10, date '2026-11-03') or booking.active_date > today + 14
      or booking.active_date is distinct from item.day or booking.updated_at is distinct from item.updated_at
      or booking.sales_type = 'free_item' or (booking.stock_out is true and booking.rider_id is not null)
      or p_day < booking.active_date or (not p_already_called and p_day = booking.active_date)
      or (p_already_called and booking.sales_type = 'refund') then continue; end if;

    select * into previous from public.order_confirmation_calls where delivery_id = booking.id for update;
    if previous.called_at is distinct from item.call_at or previous.outcome is distinct from item.call_outcome
      or previous.outcome in ('cancelled','wrong_number') then continue; end if;
    if p_day = booking.active_date and previous.outcome = 'confirmed' and
      (booking.reschedule_at is null or previous.called_at >= booking.reschedule_at) then continue; end if;

    recorded_at := clock_timestamp();
    reason := 'Postponed to ' || p_day || ' by ' || staff_name || ' (Calls & scheduling)';
    if p_day > booking.active_date then
      update public.deliveries set rescheduled_to = p_day, reschedule_requested_to = null,
        reschedule_reason = left(reason, 300), reschedule_by = p_actor, reschedule_at = recorded_at,
        reschedule_validated_by = p_actor, reschedule_validated_at = recorded_at, reschedule_declined_at = null,
        updated_at = recorded_at where id = booking.id;
      if (booking.active_date < today or exists (
        select 1 from public.rider_sheet_issues s where s.sheet_date = booking.active_date and s.rider_id = booking.rider_id
          and s.orders @> jsonb_build_array(jsonb_build_object('id', booking.id))
      )) and not exists (
        select 1 from public.delivery_attempts a where a.delivery_id = booking.id and a.attempt_date = booking.active_date
      ) then
        insert into public.delivery_attempts (delivery_id, attempt_no, attempt_date, status, rider_id, notes)
        select booking.id, coalesce(max(a.attempt_no), 0) + 1, booking.active_date, 'not_attempted', booking.rider_id, reason
        from public.delivery_attempts a where a.delivery_id = booking.id;
      end if;
      insert into public.delivery_change_log (delivery_id, changed_by, field, old_value, new_value, reason)
      values (booking.id, p_actor, 'rescheduled_to', booking.rescheduled_to::text, p_day::text,
        'Order of ' || booking.active_date || ' postponed (Calls & scheduling).');
      moved := moved + 1;
    end if;

    if p_already_called then
      recorded_at := greatest(clock_timestamp(), recorded_at, booking.reschedule_at);
      if previous.delivery_id is null then
        insert into public.order_confirmation_calls (delivery_id, outcome, called_by, called_by_name, called_at, note, result_reason)
        values (booking.id, 'confirmed', p_actor, staff_name, recorded_at, 'Customer already agreed to ' || p_day || ' (Calls & scheduling batch).', 'already_called');
      else
        update public.order_confirmation_calls set outcome = 'confirmed', called_by = p_actor, called_by_name = staff_name,
          called_at = recorded_at, attempts = 1, retry_at = null,
          note = 'Customer already agreed to ' || p_day || ' (Calls & scheduling batch).', result_reason = 'already_called'
        where delivery_id = booking.id;
      end if;
      insert into public.delivery_change_log (delivery_id, changed_by, field, old_value, new_value, reason)
      values (booking.id, p_actor, 'confirmation_call', previous.outcome, 'already_called',
        'Customer already agreed to delivery on ' || p_day || ' (Calls & scheduling batch).');
    elsif booking.sales_type is distinct from 'refund' then
      if previous.delivery_id is not null then
        update public.order_confirmation_calls set outcome = 'callback', attempts = 1, retry_at = recorded_at,
          result_reason = null, note = 'Postponed to ' || p_day || ' - call the client again for the new day'
        where delivery_id = booking.id;
      end if;
      to_call := to_call + 1;
    end if;
    processed := processed + 1;
  end loop;
  return jsonb_build_object('ok', true, 'processed', processed, 'moved', moved, 'toCall', to_call);
end;
$$;

revoke all on function public.schedule_storekeeper_call_batch(uuid, date, boolean, jsonb) from public, anon, authenticated;
grant execute on function public.schedule_storekeeper_call_batch(uuid, date, boolean, jsonb) to service_role;
