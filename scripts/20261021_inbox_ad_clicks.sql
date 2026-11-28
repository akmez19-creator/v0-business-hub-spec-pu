-- Every ad click a customer makes, on both channels, so a thread knows its
-- LATEST ad (the current subject) and the history of what they clicked and
-- ordered before. Until now only the first click was kept: Messenger via
-- messenger_ad_refs (ignoreDuplicates), WhatsApp via first_ad_*. A customer
-- who ordered the Phone Holder in September and clicks the Juicer today was
-- still shown - and sold - the Phone Holder (owner, 21 Oct 2026).

CREATE TABLE IF NOT EXISTS public.inbox_ad_clicks (
  id bigserial PRIMARY KEY,
  channel text NOT NULL CHECK (channel IN ('messenger', 'whatsapp')),
  -- Messenger: the Page; WhatsApp: the business number. One of the two is set.
  page_id text,
  phone_number_id text,
  -- PSID on Messenger, wa_id on WhatsApp.
  customer_id text NOT NULL,
  ad_id text NOT NULL,
  ad_name text,
  ref text,
  source text,
  clicked_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS inbox_ad_clicks_unique
  ON public.inbox_ad_clicks (channel, coalesce(page_id, ''), coalesce(phone_number_id, ''), customer_id, ad_id, clicked_at);
CREATE INDEX IF NOT EXISTS inbox_ad_clicks_thread
  ON public.inbox_ad_clicks (channel, customer_id, clicked_at DESC);
CREATE INDEX IF NOT EXISTS inbox_ad_clicks_ad
  ON public.inbox_ad_clicks (ad_id, clicked_at DESC);

ALTER TABLE public.inbox_ad_clicks ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS inbox_ad_clicks_read ON public.inbox_ad_clicks;
CREATE POLICY inbox_ad_clicks_read ON public.inbox_ad_clicks FOR SELECT TO authenticated USING (true);

-- WhatsApp: the latest click next to the first one.
ALTER TABLE public.whatsapp_conversations
  ADD COLUMN IF NOT EXISTS latest_ad_id text,
  ADD COLUMN IF NOT EXISTS latest_ad_name text,
  ADD COLUMN IF NOT EXISTS latest_ad_at timestamptz;

-- Backfill WhatsApp from the referral Meta attached to each message.
INSERT INTO public.inbox_ad_clicks (channel, phone_number_id, customer_id, ad_id, source, clicked_at)
SELECT 'whatsapp', phone_number_id, wa_id, raw->'referral'->>'source_id', raw->'referral'->>'source_type', created_at
FROM public.whatsapp_messages
WHERE direction = 'in' AND raw->'referral'->>'source_id' IS NOT NULL
ON CONFLICT DO NOTHING;

-- Backfill Messenger from the first-touch table (older clicks beyond the first were never kept).
INSERT INTO public.inbox_ad_clicks (channel, page_id, customer_id, ad_id, ad_name, ref, source, clicked_at)
SELECT 'messenger', page_id, sender_id, ad_id, ad_name, ref, source, first_seen
FROM public.messenger_ad_refs
WHERE ad_id IS NOT NULL
ON CONFLICT DO NOTHING;

UPDATE public.whatsapp_conversations c
SET latest_ad_id = x.ad_id,
    latest_ad_at = x.clicked_at,
    latest_ad_name = CASE WHEN c.first_ad_id = x.ad_id THEN c.first_ad_name ELSE NULL END
FROM (
  SELECT DISTINCT ON (phone_number_id, customer_id) phone_number_id, customer_id, ad_id, clicked_at
  FROM public.inbox_ad_clicks WHERE channel = 'whatsapp'
  ORDER BY phone_number_id, customer_id, clicked_at DESC
) x
WHERE c.phone_number_id = x.phone_number_id AND c.wa_id = x.customer_id
  AND (c.latest_ad_id IS DISTINCT FROM x.ad_id);
