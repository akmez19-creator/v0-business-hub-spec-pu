begin;
alter table public.order_confirmation_calls
  add column if not exists result_reason text,
  add column if not exists no_answer_history jsonb not null default '[]'::jsonb check (jsonb_typeof(no_answer_history) = 'array' and jsonb_array_length(no_answer_history) <= 12);
commit;
