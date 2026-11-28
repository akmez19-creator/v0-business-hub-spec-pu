-- The TV wall gets a period picker (a day, a week, a month, all time). Every
-- stats function that scoped to ONE entry date now also takes p_entry_to:
--   p_entry_date NULL                  -> every delivery on file
--   p_entry_date set, p_entry_to NULL  -> that single day (unchanged behaviour)
--   both set                           -> entry_date BETWEEN the two, inclusive
-- Old signatures are dropped so named-argument calls keep resolving to exactly
-- one function (a defaulted trailing parameter keeps 2- and 3-argument callers
-- working).

DROP FUNCTION IF EXISTS public.attribute_deliveries_to_products(text[], date, jsonb);
DROP FUNCTION IF EXISTS public.get_product_client_stats(text[], date, jsonb);
DROP FUNCTION IF EXISTS public.get_product_page_client_stats(text[], date, jsonb);
DROP FUNCTION IF EXISTS public.get_ad_revenue_stats(date);
DROP FUNCTION IF EXISTS public.get_ad_revenue_unattributed(date);

CREATE OR REPLACE FUNCTION public.attribute_deliveries_to_products(
  p_names text[],
  p_entry_date date DEFAULT NULL,
  p_ad_ids jsonb DEFAULT NULL,
  p_entry_to date DEFAULT NULL
)
RETURNS TABLE(id uuid, contact_1 text, status text, medium text, name text)
LANGUAGE sql STABLE AS $$
  WITH ad_owner AS (
    SELECT a.value #>> '{}' AS ad_id, min(e.key) AS name
    FROM jsonb_each(COALESCE(p_ad_ids, '{}'::jsonb)) AS e
    CROSS JOIN LATERAL jsonb_array_elements(
      CASE WHEN jsonb_typeof(e.value) = 'array' THEN e.value ELSE '[]'::jsonb END
    ) AS a
    WHERE e.key = ANY(p_names)
    GROUP BY a.value #>> '{}'
  ),
  scoped AS (
    SELECT d.id, d.contact_1, d.status, d.medium, d.products, d.ad_id
    FROM deliveries d
    WHERE p_entry_date IS NULL
       OR (p_entry_to IS NULL AND d.entry_date = p_entry_date)
       OR (p_entry_to IS NOT NULL AND d.entry_date BETWEEN p_entry_date AND p_entry_to)
  ),
  by_ad AS (
    SELECT s.id, s.contact_1, s.status, s.medium, o.name
    FROM scoped s
    JOIN ad_owner o ON o.ad_id = s.ad_id
  ),
  by_name AS (
    SELECT DISTINCT ON (s.id)
      s.id, s.contact_1, s.status, s.medium, n.name
    FROM scoped s
    JOIN unnest(p_names) AS n(name)
      ON s.products ILIKE '%' || n.name || '%'
    WHERE NOT EXISTS (SELECT 1 FROM by_ad b WHERE b.id = s.id)
    ORDER BY s.id, length(n.name) DESC, n.name
  )
  SELECT * FROM by_ad
  UNION ALL
  SELECT * FROM by_name;
$$;

CREATE OR REPLACE FUNCTION public.get_product_client_stats(
  p_names text[],
  p_entry_date date DEFAULT NULL,
  p_ad_ids jsonb DEFAULT NULL,
  p_entry_to date DEFAULT NULL
)
RETURNS TABLE(product_name text, client_count bigint, delivered_client_count bigint, order_count bigint)
LANGUAGE sql STABLE AS $$
  SELECT
    n.name AS product_name,
    COUNT(DISTINCT normalize_mru_phone(b.contact_1))
      FILTER (WHERE normalize_mru_phone(b.contact_1) IS NOT NULL) AS client_count,
    COUNT(DISTINCT normalize_mru_phone(b.contact_1))
      FILTER (WHERE b.status = 'delivered' AND normalize_mru_phone(b.contact_1) IS NOT NULL) AS delivered_client_count,
    COUNT(b.id) AS order_count
  FROM unnest(p_names) AS n(name)
  LEFT JOIN attribute_deliveries_to_products(p_names, p_entry_date, p_ad_ids, p_entry_to) AS b
    ON b.name = n.name
  GROUP BY n.name;
$$;

CREATE OR REPLACE FUNCTION public.get_product_page_client_stats(
  p_names text[],
  p_entry_date date DEFAULT NULL,
  p_ad_ids jsonb DEFAULT NULL,
  p_entry_to date DEFAULT NULL
)
RETURNS TABLE(product_name text, medium text, client_count bigint)
LANGUAGE sql STABLE AS $$
  SELECT
    b.name AS product_name,
    COALESCE(NULLIF(TRIM(b.medium), ''), 'Unknown') AS medium,
    COUNT(DISTINCT normalize_mru_phone(b.contact_1))
      FILTER (WHERE normalize_mru_phone(b.contact_1) IS NOT NULL) AS client_count
  FROM attribute_deliveries_to_products(p_names, p_entry_date, p_ad_ids, p_entry_to) AS b
  GROUP BY b.name, COALESCE(NULLIF(TRIM(b.medium), ''), 'Unknown');
$$;

CREATE OR REPLACE FUNCTION public.get_ad_revenue_stats(
  p_entry_date date DEFAULT NULL,
  p_entry_to date DEFAULT NULL
)
RETURNS TABLE(ad_id text, orders bigint, revenue numeric, clients bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  select
    d.ad_id,
    count(*)::bigint                                         as orders,
    coalesce(sum(d.amount), 0)::numeric                      as revenue,
    count(distinct normalize_mru_phone(d.contact_1))::bigint as clients
  from deliveries d
  where d.ad_id ~ '^[0-9]{6,}$'
    and (p_entry_date is null
         or (p_entry_to is null and d.entry_date = p_entry_date)
         or (p_entry_to is not null and d.entry_date between p_entry_date and p_entry_to))
  group by d.ad_id;
$$;

CREATE OR REPLACE FUNCTION public.get_ad_revenue_unattributed(
  p_entry_date date DEFAULT NULL,
  p_entry_to date DEFAULT NULL
)
RETURNS TABLE(labelled_orders bigint, labelled_revenue numeric, missing_orders bigint, missing_revenue numeric)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  select
    count(*) filter (where d.ad_id is not null)::bigint                     as labelled_orders,
    coalesce(sum(d.amount) filter (where d.ad_id is not null), 0)::numeric  as labelled_revenue,
    count(*) filter (where d.ad_id is null)::bigint                         as missing_orders,
    coalesce(sum(d.amount) filter (where d.ad_id is null), 0)::numeric      as missing_revenue
  from deliveries d
  where (d.ad_id is null or d.ad_id !~ '^[0-9]{6,}$')
    and (p_entry_date is null
         or (p_entry_to is null and d.entry_date = p_entry_date)
         or (p_entry_to is not null and d.entry_date between p_entry_date and p_entry_to));
$$;
