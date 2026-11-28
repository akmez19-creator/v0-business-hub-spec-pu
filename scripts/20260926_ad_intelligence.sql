-- Public Ad Library observations are separate from owned-account performance.
-- Missing ads never become inactive; immutable observations are append-only.
create table if not exists public.ad_intelligence_pages (
  page_id text primary key check (page_id ~ '^\d{1,64}$'),
  name text not null, url text,
  first_seen timestamptz not null, last_seen timestamptz not null
);
create table if not exists public.ad_intelligence_ads (
  ad_id text primary key check (ad_id ~ '^\d{1,64}$'),
  page_id text not null references public.ad_intelligence_pages(page_id),
  data jsonb not null,
  first_seen timestamptz not null, last_seen timestamptz not null, last_active_seen timestamptz,
  constraint ad_intelligence_identity check (
    coalesce(data->>'ad_id' = ad_id and data->>'page_id' = page_id, false)
  )
);
create index if not exists ad_intelligence_ads_page on public.ad_intelligence_ads(page_id);
create index if not exists ad_intelligence_ads_seen on public.ad_intelligence_ads(first_seen desc, ad_id);
create index if not exists ad_intelligence_ads_active on public.ad_intelligence_ads((data->>'is_active'), last_seen desc);
create index if not exists ad_intelligence_ads_start on public.ad_intelligence_ads((data->>'start_date'), ad_id);
create index if not exists ad_intelligence_ads_category on public.ad_intelligence_ads((data->>'category'));
create index if not exists ad_intelligence_ads_domain on public.ad_intelligence_ads((data->>'destination_domain'));
create index if not exists ad_intelligence_ads_price on public.ad_intelligence_ads(((data->>'price_mur')::numeric));
create index if not exists ad_intelligence_ads_platforms on public.ad_intelligence_ads using gin((data->'platforms'));
create index if not exists ad_intelligence_ads_search on public.ad_intelligence_ads using gin(
  to_tsvector('simple', coalesce(data->>'copy','') || ' ' || coalesce(data->>'headline','') || ' ' || coalesce(data->>'page_name',''))
);
create table if not exists public.ad_intelligence_scopes (
  scope_id text primary key,
  kind text not null check (kind in ('search','page')),
  source_url text not null, page_id text, label text not null,
  next_due timestamptz not null default now(), last_success timestamptz,
  created_at timestamptz not null default now(),
  check ((kind = 'page' and page_id is not null and page_id ~ '^\d{1,64}$') or (kind = 'search' and page_id is null))
);
create index if not exists ad_intelligence_scopes_due on public.ad_intelligence_scopes(next_due, scope_id);
create table if not exists public.ad_intelligence_runs (
  id uuid primary key default gen_random_uuid(),
  scope_id text not null references public.ad_intelligence_scopes(scope_id),
  mode text not null check (mode in ('test','recurring')),
  status text not null check (status in ('reserved','polling','importing','complete','partial','failed','uncertain')),
  provider_run_id text unique, dataset_id text,
  dataset_offset integer not null default 0 check (dataset_offset >= 0),
  received integer not null default 0 check (received >= 0),
  rejected integer not null default 0 check (rejected >= 0),
  unknown_status integer not null default 0 check (unknown_status >= 0),
  explicit_complete boolean not null default false, explicit_incomplete boolean not null default false,
  reserved_usd numeric(10,4) not null check (reserved_usd > 0 and reserved_usd <= 20),
  budget_day date not null default (now() at time zone 'UTC')::date,
  max_results integer not null check (max_results between 1 and 10000),
  timeout_seconds integer not null check (timeout_seconds between 30 and 900),
  lease_key uuid, lease_until timestamptz,
  error text, created_at timestamptz not null default now(), finished_at timestamptz
);
-- Transient read failures are counted per run so a permanently broken read is quarantined
-- instead of being re-claimed every tick ahead of every other scope.
alter table public.ad_intelligence_runs add column if not exists attempts integer not null default 0 check (attempts >= 0);
create unique index if not exists ad_intelligence_one_open_scope on public.ad_intelligence_runs(scope_id)
  where status in ('reserved','polling','importing','uncertain');
create unique index if not exists ad_intelligence_one_test on public.ad_intelligence_runs(mode) where mode = 'test';
create index if not exists ad_intelligence_runs_day on public.ad_intelligence_runs(budget_day);
create index if not exists ad_intelligence_runs_resume on public.ad_intelligence_runs(status, lease_until, created_at);
create table if not exists public.ad_intelligence_observations (
  run_id uuid not null references public.ad_intelligence_runs(id),
  ad_id text not null, page_id text not null, observed_at timestamptz not null, data jsonb not null,
  primary key (run_id, ad_id)
);
create index if not exists ad_intelligence_observations_ad on public.ad_intelligence_observations(ad_id, observed_at desc, run_id desc);
create table if not exists public.ad_intelligence_page_snapshots (
  run_id uuid primary key references public.ad_intelligence_runs(id),
  page_id text not null, active_count integer not null check (active_count >= 0),
  observed_at timestamptz not null, source_url text not null
);
create index if not exists ad_intelligence_snapshots_page on public.ad_intelligence_page_snapshots(page_id, source_url, observed_at desc);

alter table public.ad_intelligence_pages enable row level security;
alter table public.ad_intelligence_ads enable row level security;
alter table public.ad_intelligence_scopes enable row level security;
alter table public.ad_intelligence_runs enable row level security;
alter table public.ad_intelligence_observations enable row level security;
alter table public.ad_intelligence_page_snapshots enable row level security;
revoke all on public.ad_intelligence_pages, public.ad_intelligence_ads, public.ad_intelligence_scopes,
  public.ad_intelligence_runs, public.ad_intelligence_observations, public.ad_intelligence_page_snapshots from public, anon, authenticated, service_role;
grant select, insert, update on public.ad_intelligence_pages, public.ad_intelligence_ads,
  public.ad_intelligence_scopes, public.ad_intelligence_runs to service_role;
grant select, insert on public.ad_intelligence_observations, public.ad_intelligence_page_snapshots to service_role;

create or replace function public.ad_intelligence_immutable()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  raise exception 'Ad Intelligence snapshots are immutable';
end $$;
drop trigger if exists ad_intelligence_observations_immutable on public.ad_intelligence_observations;
create trigger ad_intelligence_observations_immutable before update or delete on public.ad_intelligence_observations
  for each row execute function public.ad_intelligence_immutable();
drop trigger if exists ad_intelligence_snapshots_immutable on public.ad_intelligence_page_snapshots;
create trigger ad_intelligence_snapshots_immutable before update or delete on public.ad_intelligence_page_snapshots
  for each row execute function public.ad_intelligence_immutable();

-- Reservations and singleton test eligibility are checked inside the same lock.
create or replace function public.ad_intelligence_claim(
  p_scopes jsonb, p_reserve numeric, p_daily numeric, p_max_results integer,
  p_lease_seconds integer, p_timeout_seconds integer default 300, p_mode text default 'test'
) returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  r public.ad_intelligence_runs;
  s public.ad_intelligence_scopes;
  x jsonb;
  used numeric;
begin
  if p_reserve is null or p_reserve not between 0.01 and 20 or p_daily is null or p_daily < p_reserve or p_daily > 100
    or p_max_results is null or p_max_results not between 1 and 10000
    or p_lease_seconds is null or p_lease_seconds not between 30 and 300
    or p_timeout_seconds is null or p_timeout_seconds not between 30 and 900
    or p_mode is null or p_mode not in ('test','recurring')
    or p_scopes is null or jsonb_typeof(p_scopes) <> 'array' then
    raise exception 'Invalid collection limits';
  end if;
  if jsonb_array_length(p_scopes) > 100 then raise exception 'Too many scopes'; end if;
  if p_mode = 'test' and (p_reserve > 0.5 or p_max_results > 50 or p_timeout_seconds > 300
    or jsonb_array_length(p_scopes) <> 1 or p_scopes->0->>'scope_id' is distinct from 'test:mauritius') then
    raise exception 'Test must use the single bounded Mauritius scope';
  end if;
  perform pg_advisory_xact_lock(20260926, 1);
  for x in select value from jsonb_array_elements(p_scopes) loop
    insert into public.ad_intelligence_scopes(scope_id, kind, source_url, page_id, label)
      values (x->>'scope_id', x->>'kind', x->>'source_url', x->>'page_id', x->>'label')
      on conflict(scope_id) do nothing;
  end loop;
  update public.ad_intelligence_runs set status = 'uncertain',
    error = 'Submission lease expired; reconcile the provider run before resolving.', lease_key = null, lease_until = null
    where status = 'reserved' and (lease_until is null or lease_until <= clock_timestamp());
  select * into r from public.ad_intelligence_runs
    where status in ('polling','importing') and (lease_until is null or lease_until <= clock_timestamp())
    order by created_at, id for update skip locked limit 1;
  if r.id is not null then
    update public.ad_intelligence_runs set lease_key = gen_random_uuid(), lease_until = now() + make_interval(secs => p_lease_seconds)
      where id = r.id returning * into r;
    select * into s from public.ad_intelligence_scopes where scope_id = r.scope_id;
    return jsonb_build_object('run', to_jsonb(r), 'scope', to_jsonb(s));
  end if;
  if p_mode = 'test' and exists(select 1 from public.ad_intelligence_runs where mode = 'test') then
    return jsonb_build_object('status','test_exists','message','The single test has already been reserved. Check its saved state; another paid test will not be launched.');
  end if;
  select coalesce(sum(reserved_usd), 0) into used from public.ad_intelligence_runs
    where budget_day = (now() at time zone 'UTC')::date or status = 'uncertain';
  if used + p_reserve > p_daily then
    return jsonb_build_object('status','budget','message','Daily reserved collection budget reached. Uncertain reservations remain held across days.');
  end if;
  -- One active run globally bounds both provider concurrency and in-flight work.
  if exists(select 1 from public.ad_intelligence_runs where status in ('reserved','polling','importing')) then
    return jsonb_build_object('status','busy','message','An existing collection step holds the lease or is waiting for its next poll.');
  end if;
  select q.* into s from public.ad_intelligence_scopes q
    where q.next_due <= now() and (p_mode <> 'test' or q.scope_id = 'test:mauritius')
      and (p_mode <> 'recurring' or q.scope_id <> 'test:mauritius')
      and not exists(select 1 from public.ad_intelligence_runs z where z.scope_id = q.scope_id and z.status in ('reserved','polling','importing','uncertain'))
    order by q.next_due, q.created_at, q.scope_id for update skip locked limit 1;
  if s.scope_id is null then return jsonb_build_object('status','idle','message','No collection scope is due.'); end if;
  insert into public.ad_intelligence_runs(scope_id, mode, status, reserved_usd, max_results, timeout_seconds, lease_key, lease_until)
    values (s.scope_id, p_mode, 'reserved', p_reserve, p_max_results, p_timeout_seconds, gen_random_uuid(), now() + make_interval(secs => p_lease_seconds)) returning * into r;
  return jsonb_build_object('run', to_jsonb(r), 'scope', to_jsonb(s));
end $$;

create or replace function public.ad_intelligence_transition(p_id uuid, p_lease uuid, p_operation text, p_payload jsonb)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  r public.ad_intelligence_runs;
  s public.ad_intelligence_scopes;
  x jsonb;
  existing_data jsonb;
  n integer;
  rejected_rows integer := 0;
  unknown_rows integer := 0;
  complete_scope boolean;
begin
  select * into r from public.ad_intelligence_runs where id = p_id for update;
  -- Explicit null checks are essential: SQL NULL comparisons do not evaluate true.
  if r.id is null or p_lease is null or r.lease_key is null or r.lease_until is null
    or r.lease_key is distinct from p_lease or r.lease_until <= clock_timestamp()
    or r.status not in ('reserved','polling','importing') then
    return jsonb_build_object('owned', false);
  end if;
  if p_payload is null or jsonb_typeof(p_payload) <> 'object' then raise exception 'Invalid transition payload'; end if;
  select * into s from public.ad_intelligence_scopes where scope_id = r.scope_id;
  if p_operation = 'submitted' then
    if r.status <> 'reserved' or coalesce(p_payload->>'providerRunId','') !~ '^[a-zA-Z0-9_-]{1,100}$'
      or (p_payload->>'datasetId' is not null and p_payload->>'datasetId' !~ '^[a-zA-Z0-9_-]{1,100}$') then raise exception 'Invalid submission transition'; end if;
    update public.ad_intelligence_runs set status = 'polling', provider_run_id = p_payload->>'providerRunId',
      dataset_id = p_payload->>'datasetId', lease_key = null, lease_until = null where id = r.id;
  elsif p_operation = 'ready' then
    if r.status <> 'polling' or coalesce(p_payload->>'datasetId','') !~ '^[a-zA-Z0-9_-]{1,100}$'
      or (r.dataset_id is not null and r.dataset_id is distinct from p_payload->>'datasetId') then raise exception 'Invalid dataset transition'; end if;
    -- Import is a separate tick, never a second exhausted GET sequence in this request.
    update public.ad_intelligence_runs set status = 'importing', dataset_id = p_payload->>'datasetId', attempts = 0, lease_key = null, lease_until = null where id = r.id;
  elsif p_operation = 'release' then
    -- The provider run is still working: a normal poll, not a failure. Attempts are untouched.
    if r.status not in ('polling','importing') then raise exception 'Only reads can release their lease'; end if;
    update public.ad_intelligence_runs set lease_key = null, lease_until = now() + interval '60 seconds' where id = r.id;
  elsif p_operation = 'retry' then
    -- A read failed for a possibly transient reason: back off exponentially and quarantine after the ceiling.
    if r.status not in ('polling','importing') then raise exception 'Only reads can schedule a retry'; end if;
    if r.attempts + 1 >= 6 then
      update public.ad_intelligence_runs set status = 'failed', attempts = attempts + 1,
        error = left(coalesce(p_payload->>'error', 'Provider read failed repeatedly.'), 240) || ' Retry ceiling reached; the saved provider identity and reservation are kept.',
        finished_at = now(), lease_key = null, lease_until = null where id = r.id;
      update public.ad_intelligence_scopes set next_due = now() + interval '6 hours' where scope_id = s.scope_id;
    else
      update public.ad_intelligence_runs set attempts = attempts + 1, error = left(p_payload->>'error', 300), lease_key = null,
        lease_until = now() + make_interval(secs => least(1800, 60 * power(2, r.attempts))) where id = r.id;
    end if;
  elsif p_operation = 'uncertain' then
    if r.status <> 'reserved' then raise exception 'Only an unacknowledged submission may be quarantined'; end if;
    update public.ad_intelligence_runs set status = 'uncertain', error = left(p_payload->>'error',300), lease_key = null, lease_until = null where id = r.id;
  elsif p_operation = 'failed' then
    if r.status not in ('polling','importing') then raise exception 'Invalid failure transition'; end if;
    update public.ad_intelligence_runs set status = 'failed', error = left(p_payload->>'error',300), finished_at = now(), lease_key = null, lease_until = null where id = r.id;
    update public.ad_intelligence_scopes set next_due = now() + interval '6 hours' where scope_id = s.scope_id;
  elsif p_operation = 'commit' then
    if r.status <> 'importing' then raise exception 'Run is not importing'; end if;
    if p_payload->>'offset' is null or (p_payload->>'offset')::integer is distinct from r.dataset_offset then
      return jsonb_build_object('owned',false,'reason','Offset changed');
    end if;
    n := (p_payload->>'nextOffset')::integer;
    if n is null or n < r.dataset_offset or n > r.max_results or n - r.dataset_offset > 500
      or p_payload->'ads' is null or jsonb_typeof(p_payload->'ads') <> 'array' then raise exception 'Invalid bounded batch'; end if;
    if jsonb_array_length(p_payload->'ads') > n - r.dataset_offset
      or coalesce((p_payload->>'rejected')::integer, 0) < 0 then raise exception 'Invalid batch accounting'; end if;
    if n = r.dataset_offset and not coalesce((p_payload->>'finished')::boolean, false) then raise exception 'Dataset did not advance'; end if;
    for x in select value from jsonb_array_elements(p_payload->'ads') loop
      if coalesce(x->>'ad_id','') !~ '^\d{1,64}$' or coalesce(x->>'page_id','') !~ '^\d{1,64}$'
        or x->>'page_name' is null or x->>'source_url' is distinct from s.source_url then raise exception 'Missing stable identity or wrong source'; end if;
      if s.kind = 'page' and x->>'page_id' is distinct from s.page_id then rejected_rows := rejected_rows + 1; continue; end if;
      if exists(select 1 from public.ad_intelligence_ads where ad_id = x->>'ad_id' and page_id <> x->>'page_id') then rejected_rows := rejected_rows + 1; continue; end if;
      if jsonb_typeof(x->'is_active') is distinct from 'boolean' then unknown_rows := unknown_rows + 1; end if;
      select data into existing_data from public.ad_intelligence_observations where run_id = r.id and ad_id = x->>'ad_id';
      if found then
        if existing_data is distinct from x then rejected_rows := rejected_rows + 1; end if;
        continue;
      end if;
      insert into public.ad_intelligence_observations(run_id, ad_id, page_id, observed_at, data)
        values (r.id, x->>'ad_id', x->>'page_id', r.created_at, x);
      insert into public.ad_intelligence_pages(page_id, name, url, first_seen, last_seen)
        values (x->>'page_id', x->>'page_name', x->>'page_url', r.created_at, r.created_at)
        on conflict(page_id) do update set
          first_seen = least(ad_intelligence_pages.first_seen, excluded.first_seen),
          name = case when excluded.last_seen >= ad_intelligence_pages.last_seen then excluded.name else ad_intelligence_pages.name end,
          url = case when excluded.last_seen >= ad_intelligence_pages.last_seen then excluded.url else ad_intelligence_pages.url end,
          last_seen = greatest(ad_intelligence_pages.last_seen, excluded.last_seen);
      insert into public.ad_intelligence_ads(ad_id, page_id, data, first_seen, last_seen, last_active_seen)
        values (x->>'ad_id', x->>'page_id', x, r.created_at, r.created_at, case when x->>'is_active' = 'true' then r.created_at end)
        on conflict(ad_id) do update set
          first_seen = least(ad_intelligence_ads.first_seen, excluded.first_seen),
          data = case when excluded.last_seen >= ad_intelligence_ads.last_seen then excluded.data else ad_intelligence_ads.data end,
          last_seen = greatest(ad_intelligence_ads.last_seen, excluded.last_seen),
          last_active_seen = greatest(ad_intelligence_ads.last_active_seen, excluded.last_active_seen);
      insert into public.ad_intelligence_scopes(scope_id, kind, source_url, page_id, label, next_due)
        values ('page:' || (x->>'page_id'), 'page',
          'https://www.facebook.com/ads/library/?active_status=all&ad_type=all&country=MU&media_type=all&search_type=page&view_all_page_id=' || (x->>'page_id'),
          x->>'page_id', x->>'page_name', now() + interval '1 hour') on conflict(scope_id) do nothing;
    end loop;
    update public.ad_intelligence_runs set dataset_offset = n, attempts = 0, received = received + (n - r.dataset_offset),
      rejected = rejected + coalesce((p_payload->>'rejected')::integer, 0) + rejected_rows,
      unknown_status = unknown_status + unknown_rows,
      explicit_complete = explicit_complete or coalesce((p_payload->>'explicitComplete')::boolean, false),
      explicit_incomplete = explicit_incomplete or coalesce((p_payload->>'explicitIncomplete')::boolean, false)
      where id = r.id returning * into r;
    if coalesce((p_payload->>'finished')::boolean, false) then
      complete_scope := r.explicit_complete and not r.explicit_incomplete and r.rejected = 0 and r.unknown_status = 0 and r.received < r.max_results
        and not exists(select 1 from public.ad_intelligence_observations where run_id = r.id and jsonb_typeof(data->'is_active') is distinct from 'boolean');
      update public.ad_intelligence_runs set status = case when complete_scope then 'complete' else 'partial' end,
        finished_at = now(), lease_key = null, lease_until = null where id = r.id;
      update public.ad_intelligence_scopes set next_due = now() + make_interval(hours => least(168, greatest(1, coalesce((p_payload->>'refreshHours')::integer, 24)))), last_success = now() where scope_id = s.scope_id;
      if s.kind = 'page' and complete_scope then
        insert into public.ad_intelligence_page_snapshots(run_id, page_id, active_count, observed_at, source_url)
          select r.id, s.page_id, count(*) filter(where data->>'is_active' = 'true'), r.created_at, s.source_url
          from public.ad_intelligence_observations where run_id = r.id and page_id = s.page_id;
      end if;
    else
      update public.ad_intelligence_runs set lease_key = null, lease_until = null where id = r.id;
    end if;
  else raise exception 'Unknown ingestion operation';
  end if;
  return jsonb_build_object('owned', true);
end $$;

-- Operator-only reconciliation after independently verifying Apify's run/input.
-- The original reservation remains; no UI or cron calls this RPC automatically.
create or replace function public.ad_intelligence_resolve(p_id uuid, p_provider_run_id text, p_dataset_id text, p_note text)
returns void language plpgsql security invoker set search_path = '' as $$
begin
  if length(trim(coalesce(p_note,''))) < 12 then raise exception 'A reconciliation note is required'; end if;
  if nullif(p_provider_run_id,'') is not null and p_provider_run_id !~ '^[a-zA-Z0-9_-]{1,100}$' then raise exception 'Invalid provider identity'; end if;
  if nullif(p_dataset_id,'') is not null and p_dataset_id !~ '^[a-zA-Z0-9_-]{1,100}$' then raise exception 'Invalid dataset identity'; end if;
  update public.ad_intelligence_runs set provider_run_id = nullif(p_provider_run_id,''), dataset_id = nullif(p_dataset_id,''),
    status = case when nullif(p_provider_run_id,'') is null then 'failed' else 'polling' end,
    error = left(p_note,300), finished_at = case when nullif(p_provider_run_id,'') is null then now() end,
    lease_key = null, lease_until = null where id = p_id and status = 'uncertain';
  if not found then raise exception 'Run is not awaiting reconciliation'; end if;
end $$;

create or replace function public.ad_intelligence_dashboard(p_filters jsonb, p_baselines jsonb)
returns jsonb language sql stable security invoker set search_path = '' as $$
with all_ads as not materialized (
  select a.*, case when a.data->>'start_date' is null then null
    else greatest(0, extract(day from now() - (a.data->>'start_date')::timestamptz)::integer) end as age,
    a.data->>'is_active' = 'true' as active from public.ad_intelligence_ads a
), pool_ads as not materialized (
  select * from all_ads where coalesce(p_filters->>'ecommerce','false') <> 'true' or data->>'ecommerce' = 'true'
), filtered as not materialized (
  select * from pool_ads a where
    (coalesce(p_filters->>'status','active') = 'all'
      or (p_filters->>'status' = 'unknown' and a.data->>'is_active' is null)
      or a.data->>'is_active' = case coalesce(p_filters->>'status','active') when 'inactive' then 'false' when 'active' then 'true' end)
    and (nullif(p_filters->>'keyword','') is null or to_tsvector('simple', coalesce(a.data->>'copy','') || ' ' || coalesce(a.data->>'headline','') || ' ' || coalesce(a.data->>'page_name','')) @@ websearch_to_tsquery('simple', p_filters->>'keyword'))
    and (nullif(p_filters->>'advertiser','') is null or a.page_id = p_filters->>'advertiser' or a.data->>'page_name' ilike '%' || (p_filters->>'advertiser') || '%')
    and (nullif(p_filters->>'category','') is null or a.data->>'category' = p_filters->>'category')
    and (nullif(p_filters->>'platform','') is null or a.data->'platforms' ? (p_filters->>'platform'))
    and (nullif(p_filters->>'domain','') is null or a.data->>'destination_domain' ilike '%' || (p_filters->>'domain') || '%')
    and (p_filters->>'minPrice' is null or (a.data->>'price_mur')::numeric >= (p_filters->>'minPrice')::numeric)
    and (p_filters->>'maxPrice' is null or (a.data->>'price_mur')::numeric <= (p_filters->>'maxPrice')::numeric)
    and (nullif(p_filters->>'offer','') is null or a.data->>'offer' ilike '%' || (p_filters->>'offer') || '%')
    and (p_filters->>'since' is null or (a.data->>'start_date')::timestamptz >= ((p_filters->>'since')::date::timestamp at time zone 'Indian/Mauritius'))
    and (p_filters->>'until' is null or (a.data->>'start_date')::timestamptz < (((p_filters->>'until')::date + 1)::timestamp at time zone 'Indian/Mauritius'))
    and (p_filters->>'minAge' is null or a.age >= (p_filters->>'minAge')::integer)
    and (p_filters->>'maxAge' is null or a.age <= (p_filters->>'maxAge')::integer)
), page_counts as (
  select page_id, count(*) as n, count(*) filter(where last_seen < now() - interval '3 days') as stale from all_ads where active group by page_id
), page_rows as (
  select a.data || jsonb_build_object('first_seen', a.first_seen, 'last_seen', a.last_seen, 'last_active_seen', a.last_active_seen,
    'days_since_start', a.age, 'freshness', case when a.last_seen < now() - interval '3 days' then 'stale' else 'recent' end,
    'page_active_ads', coalesce(c.n,0), 'page_stale_ads', coalesce(c.stale,0)) as row,
    row_number() over(order by case when p_filters->>'sort' = 'oldest' then a.data->>'start_date' end asc nulls last,
      case when p_filters->>'sort' = 'last_seen' then a.last_seen end desc nulls last, a.first_seen desc, a.ad_id) as ord
  from filtered a left join page_counts c using(page_id)
  order by ord limit least(200, greatest(1, coalesce((p_filters->>'pageSize')::integer,24)))
  offset (greatest(1, least(10000, coalesce((p_filters->>'page')::integer,1))) - 1) * least(200, greatest(1, coalesce((p_filters->>'pageSize')::integer,24)))
), cats as (
  select data->>'category' as category, count(*) as count from pool_ads where active group by 1 order by count(*) desc, 1
), ranked_snapshots as (
  select *, row_number() over(partition by page_id, source_url order by observed_at desc, run_id desc) as rank from public.ad_intelligence_page_snapshots
), changes as (
  select c.page_id, p.name as page_name, c.active_count as current, b.active_count as previous,
    c.active_count - b.active_count as change, c.observed_at, b.observed_at as previous_observed_at
  from ranked_snapshots c join ranked_snapshots b on b.page_id = c.page_id and b.source_url = c.source_url and b.rank = 2
    join public.ad_intelligence_pages p on p.page_id = c.page_id
  where c.rank = 1 and c.active_count <> b.active_count and coalesce(p_filters->>'ecommerce','false') <> 'true'
  order by abs(c.active_count - b.active_count) desc, c.page_id limit 20
), patterns as (
  (select 'Creative ' || left(data->>'creative_hash',10) as label, 'creative' as kind, count(*) as ads, count(distinct page_id) as advertisers
    from pool_ads where active and nullif(data->>'creative_hash','') is not null group by data->>'creative_hash' having count(*) > 1 order by count(*) desc, 1 limit 8)
  union all
  (select min(data->>'product_label') as label, 'product' as kind, count(*) as ads, count(distinct page_id) as advertisers
    from pool_ads where active and nullif(data->>'product_label','') is not null group by lower(data->>'product_label') having count(*) > 1 order by count(*) desc, 1 limit 8)
), longest as (
  select ad_id, data->>'page_name' as page_name, coalesce(nullif(data->>'headline',''), left(data->>'copy',80)) as headline,
    data->>'start_date' as start_date, age as days, last_seen from pool_ads where active and age is not null order by age desc, ad_id limit 8
), newest as (
  select ad_id, data->>'page_name' as page_name, coalesce(nullif(data->>'headline',''), left(data->>'copy',80)) as headline,
    first_seen from pool_ads where first_seen >= now() - interval '7 days' order by first_seen desc, ad_id limit 8
), page_features as (
  select a.page_id, max(a.data->>'page_name') as name, count(distinct a.ad_id) as active_count, max(a.last_seen) as last_seen,
    array_agg(distinct t.token) filter(where t.token is not null) as tokens
  from pool_ads a left join lateral jsonb_array_elements_text(a.data->'product_tokens') t(token) on true where a.active group by a.page_id
), baselines as (
  select key as label, value #>> '{}' as page_id from jsonb_each(p_baselines)
), similarity as (
  select b.label, b.page_id, exists(select 1 from page_features z where z.page_id = b.page_id) as available,
    coalesce((select jsonb_agg(z.row order by z.score desc, z.name) from (
      select c.name, round(100.0 * cardinality(overlap.words) / greatest(1, cardinality(combined.words)))::integer as score,
        jsonb_build_object('page_id', c.page_id, 'page_name', c.name, 'active_ads', c.active_count, 'last_seen', c.last_seen,
          'score', round(100.0 * cardinality(overlap.words) / greatest(1, cardinality(combined.words)))::integer,
          'reasons', jsonb_build_array('Shared inferred product keywords: ' || array_to_string(overlap.words, ', '),
            'Keyword overlap only; not sales, audience or performance similarity')) as row
      from page_features c join page_features f on f.page_id = b.page_id
      cross join lateral (select array(select unnest(coalesce(c.tokens,'{}'::text[])) intersect select unnest(coalesce(f.tokens,'{}'::text[])) order by 1) as words) overlap
      cross join lateral (select array(select unnest(coalesce(c.tokens,'{}'::text[])) union select unnest(coalesce(f.tokens,'{}'::text[]))) as words) combined
      where c.page_id not in (select page_id from baselines where page_id is not null) and c.tokens && f.tokens
      order by score desc, c.name limit 12
    ) z), '[]'::jsonb) as rows from baselines b
), recent_runs as (
  select r.id, s.label, s.kind, r.mode, r.status, r.created_at, r.finished_at, r.received, r.rejected, r.unknown_status, r.dataset_offset, r.reserved_usd, r.attempts, r.error
  from public.ad_intelligence_runs r join public.ad_intelligence_scopes s using(scope_id) order by r.created_at desc, r.id desc limit 12
)
select jsonb_build_object(
  'ads', coalesce((select jsonb_agg(row order by ord) from page_rows),'[]'::jsonb),
  'total', (select count(*) from filtered), 'page', greatest(1, least(10000, coalesce((p_filters->>'page')::integer,1))),
  'pageSize', least(200, greatest(1, coalesce((p_filters->>'pageSize')::integer,24))),
  'overview', jsonb_build_object(
    'activeAds', (select count(*) from pool_ads where active), 'advertisers', (select count(distinct page_id) from pool_ads where active),
    'newAds7d', (select count(*) from pool_ads where first_seen >= now() - interval '7 days'),
    'staleAds', (select count(*) from pool_ads where active and last_seen < now() - interval '3 days'),
    'unknownAds', (select count(*) from pool_ads where data->>'is_active' is null), 'latestObservation', (select max(last_seen) from pool_ads),
    'categories', coalesce((select jsonb_agg(to_jsonb(cats)) from cats),'[]'::jsonb),
    'activity', coalesce((select jsonb_agg(to_jsonb(changes)) from changes),'[]'::jsonb),
    'patterns', coalesce((select jsonb_agg(to_jsonb(patterns)) from patterns),'[]'::jsonb),
    'longestRunning', coalesce((select jsonb_agg(to_jsonb(longest)) from longest),'[]'::jsonb),
    'newAds', coalesce((select jsonb_agg(to_jsonb(newest)) from newest),'[]'::jsonb)
  ),
  'similarity', coalesce((select jsonb_agg(jsonb_build_object('baseline', label, 'pageId', page_id, 'available', available, 'rows', rows) order by label desc) from similarity),'[]'::jsonb),
  'coverage', jsonb_build_object(
    'scopes', (select count(*) from public.ad_intelligence_scopes), 'due', (select count(*) from public.ad_intelligence_scopes where next_due <= now()),
    'completed', (select count(*) from public.ad_intelligence_runs where status = 'complete'), 'partial', (select count(*) from public.ad_intelligence_runs where status = 'partial'),
    'failed', (select count(*) from public.ad_intelligence_runs where status = 'failed'), 'uncertain', (select count(*) from public.ad_intelligence_runs where status = 'uncertain'),
    'open', (select count(*) from public.ad_intelligence_runs where status in ('reserved','polling','importing')),
    'latestRun', (select max(created_at) from public.ad_intelligence_runs),
    'reservedToday', (select coalesce(sum(reserved_usd),0) from public.ad_intelligence_runs where budget_day = (now() at time zone 'UTC')::date),
    'heldReservations', (select coalesce(sum(reserved_usd),0) from public.ad_intelligence_runs where status = 'uncertain'),
    'runs', coalesce((select jsonb_agg(to_jsonb(recent_runs)) from recent_runs),'[]'::jsonb)
  )
);
$$;

create or replace function public.ad_intelligence_history(p_ad_id text, p_page integer default 1, p_page_size integer default 20)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object(
    'observations', coalesce((select jsonb_agg(to_jsonb(h) order by h.observed_at desc, h.run_id desc) from (
      select observed_at, data, run_id from public.ad_intelligence_observations where ad_id = p_ad_id
      order by observed_at desc, run_id desc limit least(100, greatest(1, p_page_size))
      offset (greatest(1, least(10000, p_page)) - 1) * least(100, greatest(1, p_page_size))
    ) h), '[]'::jsonb),
    'total', (select count(*) from public.ad_intelligence_observations where ad_id = p_ad_id),
    'page', greatest(1, least(10000, p_page)), 'pageSize', least(100, greatest(1, p_page_size))
  );
$$;

-- One row per observed advertiser page: the directory view that stays readable at thousands of pages.
-- Counts are the observed subset only; an absent page is never inferred to have stopped advertising.
create or replace function public.ad_intelligence_advertisers(p_filters jsonb)
returns jsonb language sql stable security invoker set search_path = '' as $$
with per_ad as not materialized (
  select a.page_id, a.ad_id, a.first_seen, a.last_seen,
    a.data->>'is_active' = 'true' as active, a.data->>'is_active' is null as unknown,
    a.data->>'ecommerce' = 'true' as ecommerce, nullif(a.data->>'category','') as category,
    nullif(a.data->>'destination_domain','') as domain, (a.data->>'price_mur')::numeric as price,
    nullif(a.data->>'start_date','') as start_date, a.data->'platforms' as platforms, a.data->'ecommerce_evidence' as evidence
  from public.ad_intelligence_ads a
), totals as (
  select page_id, count(*) as total_ads, count(*) filter(where active) as active_ads,
    count(*) filter(where ecommerce) as ecommerce_ads, count(*) filter(where unknown) as unknown_ads,
    count(*) filter(where first_seen >= now() - interval '7 days') as new_ads_7d,
    min(price) as min_price, max(price) as max_price, max(start_date) as newest_start,
    min(first_seen) as first_seen, max(last_seen) as last_seen,
    array_agg(distinct category) filter(where category is not null) as all_categories,
    array_agg(distinct domain) filter(where domain is not null) as all_domains
  from per_ad group by page_id
), top_categories as (
  select page_id, array_agg(category order by n desc, category) as categories from (
    select page_id, category, count(*) as n, row_number() over(partition by page_id order by count(*) desc, category) as rn
    from per_ad where category is not null group by page_id, category) c where rn <= 3 group by page_id
), top_domains as (
  select page_id, array_agg(domain order by n desc, domain) as domains from (
    select page_id, domain, count(*) as n, row_number() over(partition by page_id order by count(*) desc, domain) as rn
    from per_ad where domain is not null group by page_id, domain) d where rn <= 3 group by page_id
), signals as (
  select x.page_id, array_agg(distinct e.value) as evidence from per_ad x
    cross join lateral jsonb_array_elements_text(coalesce(x.evidence,'[]'::jsonb)) e where x.ecommerce group by x.page_id
), platforms as (
  select x.page_id, array_agg(distinct pl.value) as platforms from per_ad x
    cross join lateral jsonb_array_elements_text(coalesce(x.platforms,'[]'::jsonb)) pl group by x.page_id
), pages as (
  select p.page_id, p.name as page_name, p.url as page_url, t.total_ads, t.active_ads, t.ecommerce_ads, t.unknown_ads, t.new_ads_7d,
    t.min_price, t.max_price, t.newest_start, t.first_seen, t.last_seen,
    coalesce(t.all_categories,'{}'::text[]) as all_categories, coalesce(t.all_domains,'{}'::text[]) as all_domains,
    coalesce(c.categories,'{}'::text[]) as categories, coalesce(d.domains,'{}'::text[]) as domains,
    coalesce(s.evidence,'{}'::text[]) as evidence, coalesce(f.platforms,'{}'::text[]) as platforms
  from public.ad_intelligence_pages p join totals t using(page_id)
    left join top_categories c using(page_id) left join top_domains d using(page_id)
    left join signals s using(page_id) left join platforms f using(page_id)
), filtered as (
  select * from pages where
    (coalesce(p_filters->>'ecommerce','false') <> 'true' or ecommerce_ads > 0)
    and (coalesce(p_filters->>'status','active') = 'all' or active_ads > 0)
    and (nullif(p_filters->>'keyword','') is null or page_id = p_filters->>'keyword'
      or page_name ilike '%' || (p_filters->>'keyword') || '%'
      or exists(select 1 from unnest(all_domains) dom where dom ilike '%' || (p_filters->>'keyword') || '%'))
    and (nullif(p_filters->>'category','') is null or (p_filters->>'category') = any(all_categories))
), ordered as (
  select f.*, row_number() over(order by
    case when coalesce(p_filters->>'sort','active') = 'active' then f.active_ads end desc nulls last,
    case when p_filters->>'sort' = 'ads' then f.total_ads end desc nulls last,
    case when p_filters->>'sort' = 'new' then f.new_ads_7d end desc nulls last,
    case when p_filters->>'sort' = 'newest' then f.first_seen end desc nulls last,
    case when p_filters->>'sort' = 'last_seen' then f.last_seen end desc nulls last,
    case when p_filters->>'sort' = 'name' then lower(f.page_name) end asc nulls last,
    f.active_ads desc, f.total_ads desc, lower(f.page_name), f.page_id) as ord from filtered f
), page_rows as (
  select * from ordered order by ord
  limit least(500, greatest(1, coalesce((p_filters->>'pageSize')::integer,200)))
  offset (greatest(1, least(10000, coalesce((p_filters->>'page')::integer,1))) - 1) * least(500, greatest(1, coalesce((p_filters->>'pageSize')::integer,200)))
)
select jsonb_build_object(
  'advertisers', coalesce((select jsonb_agg((to_jsonb(r) - 'ord' - 'all_categories' - 'all_domains') order by r.ord) from page_rows r),'[]'::jsonb),
  'total', (select count(*) from filtered),
  'page', greatest(1, least(10000, coalesce((p_filters->>'page')::integer,1))),
  'pageSize', least(500, greatest(1, coalesce((p_filters->>'pageSize')::integer,200))),
  'summary', jsonb_build_object(
    'pages', (select count(*) from pages), 'activePages', (select count(*) from pages where active_ads > 0),
    'ecommercePages', (select count(*) from pages where ecommerce_ads > 0), 'latestObservation', (select max(last_seen) from pages))
);
$$;

revoke all on function public.ad_intelligence_immutable(),
  public.ad_intelligence_claim(jsonb,numeric,numeric,integer,integer,integer,text),
  public.ad_intelligence_transition(uuid,uuid,text,jsonb), public.ad_intelligence_resolve(uuid,text,text,text),
  public.ad_intelligence_dashboard(jsonb,jsonb), public.ad_intelligence_history(text,integer,integer),
  public.ad_intelligence_advertisers(jsonb) from public, anon, authenticated;
grant execute on function public.ad_intelligence_claim(jsonb,numeric,numeric,integer,integer,integer,text),
  public.ad_intelligence_transition(uuid,uuid,text,jsonb), public.ad_intelligence_resolve(uuid,text,text,text),
  public.ad_intelligence_dashboard(jsonb,jsonb), public.ad_intelligence_history(text,integer,integer),
  public.ad_intelligence_advertisers(jsonb) to service_role;
