-- Our newest message's text on the Messenger thread summary, so the inbox list
-- can tell "Yes" answering OUR question from "Thanks" after our answer without
-- opening the thread. Ganand Bhiwa, 11 Oct: "St saint julien d hotman?" - "Yes"
-- read as a closing acknowledgement, the thread left Needs reply, the order was
-- never taken. 21 of 246 acknowledgements in 7 days followed a question of ours.
--
-- Written forward by lib/messenger/store.ts on every outbound message; WhatsApp
-- needs no column (its list query reads the newest outbound body directly).
-- Applied to the live database on 11 Oct 2026.

ALTER TABLE public.messenger_conversations ADD COLUMN IF NOT EXISTS last_outbound_text text;

-- Backfill the threads still in play (Needs reply looks back 7 days; 30 keeps
-- search and the closed view honest too).
UPDATE public.messenger_conversations c
SET last_outbound_text = left((
  SELECT x.body FROM public.messenger_messages x
  WHERE x.page_id = c.page_id AND x.psid = c.psid AND x.direction = 'out' AND x.body IS NOT NULL
  ORDER BY x.created_at DESC, x.mid DESC LIMIT 1
), 500)
WHERE c.last_message_at > now() - interval '30 days' AND c.last_outbound_text IS NULL;
