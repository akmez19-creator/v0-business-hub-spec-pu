-- Facts about a product that the inbox AI may state to a customer beyond its
-- name and price: what an agent saved from the composer ("Pastry mat 40 x 60
-- cm") and the attributes of the supplier's 1688 listing, fetched ONCE per
-- product on an agent's click (one paid TMAPI call, cached here for good).
-- Read and written by the server with the service role; no policies on purpose.
create table if not exists public.product_facts (
  id uuid primary key default gen_random_uuid(),
  product_id uuid not null references public.products(id) on delete cascade,
  source text not null check (source in ('agent', 'listing')),
  fact text not null check (length(fact) between 2 and 400),
  -- 1688 offer id for listing facts.
  ref text,
  created_by uuid,
  created_at timestamptz not null default now()
);
create index if not exists product_facts_product_idx on public.product_facts (product_id, created_at);
alter table public.product_facts enable row level security;

-- Measurements our own team has already told customers about this product:
-- outbound messages on threads that came from the product's ads, or that carry
-- our order confirmation for it ("1 x 3Pcs Baking Set - Rs 799"). Returns raw
-- bodies that look like they carry a measurement, with the reply audit's
-- origin when the send was audited: the caller keeps only numbers a human
-- wrote. MEASURED 9 Oct: 36 of 40 audited measurement replies were unedited
-- AI drafts, and two of them gave two different sizes for the same mat.
drop function if exists public.inbox_product_told_facts(uuid, int, int);
create function public.inbox_product_told_facts(p_product_id uuid, p_days int default 180, p_limit int default 60)
returns table (channel text, body text, created_at timestamptz, origin text, ai_draft text)
language sql stable
set search_path = public
as $$
  with prod as (select name from products where id = p_product_id),
  ads as (select ad_id from page_post_ads where product_id = p_product_id and ad_id is not null),
  since as (select now() - make_interval(days => p_days) as t),
  wa_threads as (
    select distinct m.wa_id from whatsapp_messages m, since
      where m.direction = 'in' and m.created_at > since.t and m.ad_id in (select ad_id from ads)
    union
    select distinct m.wa_id from whatsapp_messages m, since, prod
      where m.direction = 'out' and m.created_at > since.t and m.body ilike '%x ' || prod.name || ' -%'
  ),
  ms_threads as (
    select distinct r.page_id, r.sender_id as psid from messenger_ad_refs r where r.ad_id in (select ad_id from ads)
    union
    select distinct m.page_id, m.psid from messenger_messages m, since, prod
      where m.direction = 'out' and m.created_at > since.t and m.body ilike '%x ' || prod.name || ' -%'
  )
  select x.channel, x.body, x.created_at, a.origin, a.ai_draft from (
    select 'whatsapp'::text as channel, m.body, m.created_at
      from whatsapp_messages m join wa_threads t on t.wa_id = m.wa_id, since
      where m.direction = 'out' and m.created_at > since.t
        and m.body ~* '\d\s?(cm|mm|inch|ml|litre|liter|kg|watt|volt|mah|[wv])\M|\d{2,}\s?[x×*]\s?\d{2,}'
    union all
    select 'messenger', m.body, m.created_at
      from messenger_messages m join ms_threads t on t.page_id = m.page_id and t.psid = m.psid, since
      where m.direction = 'out' and m.created_at > since.t
        and m.body ~* '\d\s?(cm|mm|inch|ml|litre|liter|kg|watt|volt|mah|[wv])\M|\d{2,}\s?[x×*]\s?\d{2,}'
  ) x
  left join lateral (
    select a.origin, a.ai_draft from inbox_reply_audits a
      where a.sent_text = x.body and a.created_at between x.created_at - interval '3 minutes' and x.created_at + interval '3 minutes'
      order by abs(extract(epoch from a.created_at - x.created_at)) limit 1
  ) a on true
  order by x.created_at desc
  limit p_limit
$$;
revoke all on function public.inbox_product_told_facts(uuid, int, int) from public, anon, authenticated;
grant execute on function public.inbox_product_told_facts(uuid, int, int) to service_role;
