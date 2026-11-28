begin;

create or replace function public.record_already_called_for_round(p_id uuid, p_actor uuid, p_day date, p_expected_at timestamptz, p_expected_call_at timestamptz, p_note text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  staff_name text;
  booking public.deliveries%rowtype;
  previous public.order_confirmation_calls%rowtype;
  saved uuid;
begin
  select coalesce(nullif(btrim(p.name), ''), 'Staff') into staff_name
  from public.profiles p join auth.users u on u.id = p.id
  where p.id = p_actor and p.role in ('admin','manager','marketing_agent','marketing_back_office','marketing_front_office')
    and (p.approved is true or p.role = 'admin') and lower(u.email) is distinct from 'ai-agent@akmez.system';
  if staff_name is null then return jsonb_build_object('error', 'Only approved staff can record an earlier confirmation.'); end if;
  select * into booking from public.deliveries where id = p_id for update;
  if not found or booking.status is null or booking.status not in ('pending','assigned') or booking.sales_type = 'refund' then
    return jsonb_build_object('error', 'This order is no longer open for confirmation.');
  end if;
  if p_day is null or booking.active_date is distinct from p_day or booking.updated_at is distinct from p_expected_at then
    return jsonb_build_object('error', 'The order changed. Refresh and check the scheduled day before saving.');
  end if;
  if p_day < (now() at time zone 'Indian/Mauritius')::date then return jsonb_build_object('error', 'The delivery date has passed. Check with Dispatch first.'); end if;
  select * into previous from public.order_confirmation_calls where delivery_id = p_id for update;
  if previous.called_at is distinct from p_expected_call_at then return jsonb_build_object('error', 'The last call changed. Refresh before saving.'); end if;
  if previous.outcome in ('confirmed', 'cancelled', 'wrong_number') then return jsonb_build_object('error', 'This result cannot be replaced with Already called. Refresh and review the last call.'); end if;
  if previous.delivery_id is null then
    insert into public.order_confirmation_calls (delivery_id, outcome, called_by, called_by_name, note, result_reason)
    values (p_id, 'confirmed', p_actor, staff_name, left(nullif(btrim(p_note), ''), 500), 'already_called') on conflict (delivery_id) do nothing returning delivery_id into saved;
  else
    update public.order_confirmation_calls set outcome = 'confirmed', called_by = p_actor, called_by_name = staff_name, called_at = clock_timestamp(), attempts = 1,
      retry_at = null, note = left(nullif(btrim(p_note), ''), 500), result_reason = 'already_called' where delivery_id = p_id returning delivery_id into saved;
  end if;
  if saved is null then return jsonb_build_object('error', 'Another call was saved first. Refresh before saving.'); end if;
  insert into public.delivery_change_log (delivery_id, changed_by, field, old_value, new_value, reason)
  values (p_id, p_actor, 'confirmation_call', previous.outcome, 'already_called', 'Customer already agreed to the scheduled delivery on ' || p_day::text || '.');
  return jsonb_build_object('ok', true);
end;
$$;

revoke all on function public.record_already_called_for_round(uuid, uuid, date, timestamptz, timestamptz, text) from public, anon, authenticated;
grant execute on function public.record_already_called_for_round(uuid, uuid, date, timestamptz, timestamptz, text) to service_role;

create or replace function public.reset_already_called_on_new_round() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  update public.order_confirmation_calls set outcome = 'callback', attempts = 1, retry_at = now(), result_reason = null,
    note = 'Postponed to ' || coalesce(new.active_date::text, 'an unscheduled day') || ' - call the client again for the new day'
    where delivery_id = new.id and outcome = 'confirmed' and result_reason = 'already_called';
  return new;
end;
$$;

revoke all on function public.reset_already_called_on_new_round() from public, anon, authenticated;
create trigger reset_already_called_on_new_round after update of delivery_date, rescheduled_to on public.deliveries
for each row when (old.active_date is distinct from new.active_date) execute function public.reset_already_called_on_new_round();
commit;
