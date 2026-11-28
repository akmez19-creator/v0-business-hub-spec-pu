create table public.ads_purchase_tests (
 id uuid primary key default gen_random_uuid(),
 source_campaign_id text not null unique check (source_campaign_id ~ '^[0-9]+$'),
 source_name text not null,
 account_id text not null,
 status text not null default 'preparing' check (status in ('preparing','ready','starting','active','paused','failed')),
 budget_minor integer not null check (budget_minor between 100 and 500000),
 days integer not null check (days between 4 and 14),
 currency text not null default 'USD' check (currency='USD'),
 campaign_id text unique,
 adset_id text,
 ad_ids jsonb not null default '[]'::jsonb,
 plan jsonb not null default '{}'::jsonb,
 signal_evidence text not null check (length(signal_evidence) between 20 and 2000),
 created_by uuid not null references auth.users(id),
 launched_at timestamptz,
 end_at timestamptz,
 error text,
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now(),
 check (campaign_id is null or campaign_id <> source_campaign_id)
);
alter table public.ads_purchase_tests enable row level security;
revoke all on public.ads_purchase_tests from public,anon,authenticated;
grant select,insert,update on public.ads_purchase_tests to service_role;

create function public.ads_purchase_reconciliation(p_since date, p_until date, p_campaign_ads jsonb default '{}'::jsonb)
returns table(key text,total_rows bigint,booked_rows bigint,cancelled_rows bigint,booked_value numeric,booked_clients bigint,delivered_rows bigint,delivered_value numeric,paid_rows bigint,recorded_payments numeric)
language sql stable security invoker set search_path = '' as $fn$
 with mapping as (
   select j.key as campaign, jsonb_array_elements_text(j.value) as ad
   from jsonb_each(p_campaign_ads) j
 ), unique_mapping as (
   select ad,min(campaign) as campaign from mapping group by ad having count(distinct campaign)=1
 ), base as (
   select case when nullif(trim(d.ad_id),'') is null then '__missing'
     when trim(d.ad_id) !~ '^[0-9]{6,}$' then '__label'
     else coalesce(m.campaign,'__other') end as bucket,
     coalesce(d.status,'pending') as status,d.amount,d.payment_status,
     coalesce(nullif(public.normalize_mru_phone(d.contact_1),''), d.id::text) as customer,
     coalesce(d.payment_cash,0)+coalesce(d.payment_bank,0)+coalesce(d.payment_juice,0) as split
   from public.deliveries d left join unique_mapping m on m.ad=trim(d.ad_id)
   where (p_since is null or d.entry_date>=p_since) and (p_until is null or d.entry_date<=p_until)
 )
 select case when grouping(bucket)=1 then '__total' else bucket end,
   count(*), count(*) filter(where status not in ('cancelled','canceled')),
   count(*) filter(where status in ('cancelled','canceled')),
   coalesce(sum(amount) filter(where status not in ('cancelled','canceled')),0),
   count(distinct customer) filter(where status not in ('cancelled','canceled')),
   count(*) filter(where status='delivered'),coalesce(sum(amount) filter(where status='delivered'),0),
   count(*) filter(where payment_status='paid' and status not in ('cancelled','canceled')),
   coalesce(sum(split) filter(where payment_status='paid' and status not in ('cancelled','canceled')),0)
 from base group by grouping sets ((bucket),())
$fn$;
revoke all on function public.ads_purchase_reconciliation(date,date,jsonb) from public,anon,authenticated;
grant execute on function public.ads_purchase_reconciliation(date,date,jsonb) to service_role;
