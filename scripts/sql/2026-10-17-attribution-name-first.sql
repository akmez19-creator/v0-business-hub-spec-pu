-- The wall's product rows count clients recorded UNDER THAT PRODUCT.
--
-- Before (14 Oct): the ad id won over the product name, so a Mini Speaker
-- customer who came back for a Floor Cleaner landed on the Mini Speaker row
-- ("Cl 3" on a day with zero speakers sold) and the Floor Cleaner row lost
-- its client. Now:
--   1. product name first  - the order's product matches a wall product
--   2. ad id as a rescue   - the product matches NO wall product (an order
--                            typed under another catalogue name, e.g.
--                            "Mandoline Slicer V1" on the Genuine Slicer ad)
-- Same signature, same return shape: get_product_client_stats and
-- get_product_page_client_stats are untouched.
CREATE OR REPLACE FUNCTION public.attribute_deliveries_to_products(
  p_names text[],
  p_entry_date date DEFAULT NULL::date,
  p_ad_ids jsonb DEFAULT NULL::jsonb,
  p_entry_to date DEFAULT NULL::date
)
RETURNS TABLE(id uuid, contact_1 text, status text, medium text, name text)
LANGUAGE sql
STABLE
AS $function$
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
  by_name AS (
    SELECT DISTINCT ON (s.id)
      s.id, s.contact_1, s.status, s.medium, n.name
    FROM scoped s
    JOIN unnest(p_names) AS n(name)
      ON s.products ILIKE '%' || n.name || '%'
    ORDER BY s.id, length(n.name) DESC, n.name
  ),
  by_ad AS (
    SELECT s.id, s.contact_1, s.status, s.medium, o.name
    FROM scoped s
    JOIN ad_owner o ON o.ad_id = s.ad_id
    WHERE NOT EXISTS (SELECT 1 FROM by_name b WHERE b.id = s.id)
  )
  SELECT * FROM by_name
  UNION ALL
  SELECT * FROM by_ad;
$function$;

-- Repeat buyers: orders in the window whose ad id belongs to a wall product
-- but whose product is ANOTHER wall product. Counted on the product they
-- bought (above); shown on the ad's product as "earned by this ad" so the
-- ad's return is not lost. Rs = deliveries.amount.
CREATE OR REPLACE FUNCTION public.get_product_cross_sell_stats(
  p_names text[],
  p_entry_date date DEFAULT NULL::date,
  p_ad_ids jsonb DEFAULT NULL::jsonb,
  p_entry_to date DEFAULT NULL::date
)
RETURNS TABLE(product_name text, client_count bigint, order_count bigint, amount_rs numeric)
LANGUAGE sql
STABLE
AS $function$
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
    SELECT d.id, d.contact_1, d.products, d.ad_id, d.amount
    FROM deliveries d
    WHERE d.ad_id IS NOT NULL
      AND (p_entry_date IS NULL
       OR (p_entry_to IS NULL AND d.entry_date = p_entry_date)
       OR (p_entry_to IS NOT NULL AND d.entry_date BETWEEN p_entry_date AND p_entry_to))
  ),
  by_name AS (
    SELECT DISTINCT ON (s.id) s.id, n.name
    FROM scoped s
    JOIN unnest(p_names) AS n(name) ON s.products ILIKE '%' || n.name || '%'
    ORDER BY s.id, length(n.name) DESC, n.name
  )
  SELECT
    o.name AS product_name,
    COUNT(DISTINCT normalize_mru_phone(s.contact_1))
      FILTER (WHERE normalize_mru_phone(s.contact_1) IS NOT NULL) AS client_count,
    COUNT(*) AS order_count,
    COALESCE(SUM(s.amount), 0)::numeric AS amount_rs
  FROM scoped s
  JOIN ad_owner o ON o.ad_id = s.ad_id
  JOIN by_name b ON b.id = s.id AND b.name <> o.name
  GROUP BY o.name;
$function$;
