-- Delivery time windows per locality, in the rider's run order (storekeeper module), and confirmation calls on
-- orders (Lead Desk).

DROP TABLE IF EXISTS public.route_time_windows;

CREATE TABLE IF NOT EXISTS public.locality_time_windows (
  locality_id UUID PRIMARY KEY REFERENCES public.localities(id) ON DELETE CASCADE,
  start_time TIME NOT NULL,
  end_time TIME NOT NULL CHECK (end_time > start_time),
  updated_by UUID REFERENCES public.profiles(id),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE public.locality_time_windows ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Signed-in users read time windows" ON public.locality_time_windows;
CREATE POLICY "Signed-in users read time windows" ON public.locality_time_windows FOR SELECT TO authenticated USING (true);

CREATE TABLE IF NOT EXISTS public.order_confirmation_calls (
  delivery_id UUID PRIMARY KEY REFERENCES public.deliveries(id) ON DELETE CASCADE,
  outcome TEXT NOT NULL CHECK (outcome IN ('confirmed', 'no_answer', 'callback', 'cancelled', 'wrong_number')),
  attempts INTEGER NOT NULL DEFAULT 1,
  receipt_name TEXT,
  pin_requested BOOLEAN NOT NULL DEFAULT FALSE,
  upsell_offered BOOLEAN NOT NULL DEFAULT FALSE,
  upsell_note TEXT,
  hotline_given BOOLEAN NOT NULL DEFAULT FALSE,
  note TEXT,
  retry_at TIMESTAMPTZ,
  called_by UUID REFERENCES public.profiles(id),
  called_by_name TEXT,
  called_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_order_confirmation_calls_called_at ON public.order_confirmation_calls(called_at DESC);
ALTER TABLE public.order_confirmation_calls ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Signed-in users read confirmation calls" ON public.order_confirmation_calls;
CREATE POLICY "Signed-in users read confirmation calls" ON public.order_confirmation_calls FOR SELECT TO authenticated USING (true);
-- Writes go through server actions (service role) with an explicit role check; no write policy on purpose.
