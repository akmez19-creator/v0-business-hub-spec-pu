-- Applied to the live database on 7 Oct 2026 (Supabase migration "inbox_reply_audits").
-- Every reply an agent sends from the inbox, recorded next to what the AI
-- proposed for the same turn, so the admin can see where "draft, verify,
-- send" still needs a human hand (text rewritten, order fields corrected,
-- orders raised without the AI). Written and read with the service role only.
create table if not exists public.inbox_reply_audits (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  user_id uuid not null,
  channel text not null check (channel in ('messenger', 'whatsapp', 'comment')),
  thread_key text not null,
  business text,
  customer_name text,
  -- The last customer message the agent was answering.
  customer_text text,
  ai_draft text,
  ai_notice text,
  ai_error text,
  sent_text text not null,
  -- ai = draft sent unchanged, ai_edited = draft changed, ai_replaced = draft
  -- discarded for the agent's own words, manual = no draft existed,
  -- order_link = the proforma link message.
  origin text not null check (origin in ('ai', 'ai_edited', 'ai_replaced', 'manual', 'order_link')),
  -- Word overlap between draft and sent text, 0-100.
  similarity smallint,
  order_action text not null default 'none' check (order_action in ('none', 'created', 'amended')),
  sales_type text,
  ai_order jsonb,
  sent_order jsonb,
  -- Quick Order fields the agent set by hand (the AI's value did not stand).
  touched_fields text[] not null default '{}',
  amendments jsonb,
  has_attachment boolean not null default false
);

create index if not exists inbox_reply_audits_created_idx on public.inbox_reply_audits (created_at desc);
create index if not exists inbox_reply_audits_user_idx on public.inbox_reply_audits (user_id, created_at desc);

alter table public.inbox_reply_audits enable row level security;
-- No policies on purpose: transcripts stay out of reach of the anon/auth keys.
