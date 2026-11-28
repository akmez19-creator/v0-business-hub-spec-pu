-- Applied to Supabase project jipgjluquclfetldetzd on 26 Sep 2026 as migration `guard_profile_privileges`.
--
-- Privileged profile columns (role, approved, ownership, email) may only be written by
-- server-side code (service role / auth triggers / direct DB) or an APPROVED admin session.
-- Existing RLS policies and grants are left untouched; this trigger adds a column-level guard
-- under them. Ordinary users keep name/phone/avatar/templates/last_login edits.

create or replace function public.profile_privilege_guard()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  claims jsonb := nullif(current_setting('request.jwt.claims', true), '')::jsonb;
  jwt_role text := claims->>'role';
  actor uuid := nullif(claims->>'sub', '')::uuid;
  actor_is_admin boolean := false;
  self_service_roles constant text[] := array[
    'marketing_agent','marketing_back_office','marketing_front_office','contractor','rider','storekeeper'
  ];
begin
  -- No JWT (auth trigger, direct DB, migrations) or the service role key: trusted server path.
  if jwt_role is null or jwt_role = 'service_role' then
    return new;
  end if;

  if actor is not null then
    select true into actor_is_admin
    from public.profiles p
    where p.id = actor and p.role = 'admin' and p.approved is true;
  end if;
  if coalesce(actor_is_admin, false) then
    return new;
  end if;

  if tg_op = 'INSERT' then
    if actor is null or new.id <> actor then
      raise exception 'profiles: you may only create your own profile' using errcode = '42501';
    end if;
    if new.role <> all(self_service_roles) then
      raise exception 'profiles: role % cannot be self-assigned', new.role using errcode = '42501';
    end if;
    if new.approved is true then
      raise exception 'profiles: approval is granted by an administrator' using errcode = '42501';
    end if;
    if new.contractor_id is not null or new.rider_id is not null then
      raise exception 'profiles: ownership links are assigned by an administrator' using errcode = '42501';
    end if;
    return new;
  end if;

  if new.id is distinct from old.id
     or new.role is distinct from old.role
     or new.approved is distinct from old.approved
     or new.contractor_id is distinct from old.contractor_id
     or new.rider_id is distinct from old.rider_id
     or new.email is distinct from old.email then
    raise exception 'profiles: role, approval, ownership and email can only be changed by an approved administrator'
      using errcode = '42501';
  end if;
  return new;
end;
$$;

revoke all on function public.profile_privilege_guard() from public;

drop trigger if exists profile_privilege_guard on public.profiles;
create trigger profile_privilege_guard
before insert or update on public.profiles
for each row execute function public.profile_privilege_guard();

-- Signup metadata can no longer request a privileged role. First-user bootstrap preserved.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  user_count integer;
  user_role text;
  is_approved boolean;
  self_service_roles constant text[] := array[
    'marketing_agent','marketing_back_office','marketing_front_office','contractor','rider','storekeeper'
  ];
begin
  select count(*) into user_count from public.profiles;

  if user_count = 0 then
    user_role := 'admin';
    is_approved := true;
  else
    user_role := coalesce(new.raw_user_meta_data->>'role', 'marketing_agent');
    if user_role <> all(self_service_roles) then
      user_role := 'marketing_agent';
    end if;
    is_approved := false;
  end if;

  insert into public.profiles (id, email, name, role, approved)
  values (
    new.id,
    new.email,
    coalesce(new.raw_user_meta_data->>'name', split_part(new.email, '@', 1)),
    user_role,
    is_approved
  )
  on conflict (id) do nothing;

  return new;
end;
$$;
