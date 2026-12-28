import 'server-only'
import { openingProof } from './product-question'

const waProof = `
  and c.last_inbound_at=m.created_at and c.first_ad_headline is null and c.first_ad_source_url is null
  and c.first_ad_name is null and c.first_ad_at is null and c.latest_ad_name is null and c.latest_ad_at is null
  and m.status is null and m.ad_headline is null and to_jsonb(m)->>'error' is null
  and to_jsonb(m)->>'media_mime' is null and to_jsonb(m)->>'ad_source_type' is null
  and to_jsonb(m)->>'ad_source_url' is null and to_jsonb(m)->>'ctwa_clid' is null
  and to_jsonb(m)->>'ad_media_type' is null and to_jsonb(m)->>'ad_thumbnail_url' is null
  and m.raw->'text'=jsonb_build_object('body',m.body)
  and m.raw->>'timestamp'=extract(epoch from m.created_at)::bigint::text
  and m.raw->'_inbox'='{"contentSource":"webhook","receiptOnly":false,"provisionalTimestamp":false}'::jsonb
  and m.raw-array['id','type','timestamp','from','from_user_id','text','_inbox']='{}'::jsonb
  and exists (select 1 from public.whatsapp_inbox_numbers where phone_number_id=$1 and can_send and can_read)
  and not exists (select 1 from public.inbox_autopilot_green_sends where phone_number_id=$1 and wa_id=$2)
  and not exists (select 1 from public.inbox_autopilot_green_jobs where phone_number_id=$1 and wa_id=$2)
  and not exists (select 1 from public.whatsapp_green_messages where phone_number_id=$1 and wa_id=$2)`
const messengerProof = `
  and c.last_from_customer and c.message_count=1 and c.ad_name is null and c.campaign_id is null and c.campaign_name is null
  and not m.is_echo and m.app_id is null and m.raw-array['sender','recipient','timestamp','message']='{}'::jsonb
  and m.raw->'message'=jsonb_build_object('mid',m.mid,'text',m.body)
  and m.raw->>'timestamp'=floor(extract(epoch from m.created_at)*1000)::bigint::text`
const noAutopilot = ['controls','jobs','handoff_events','staff_tasks','followups'].map(table =>
  `and not exists (select 1 from public.inbox_autopilot_${table} where business_code=$8 and channel=$7 and owner_id=$1 and customer_id=$2)`).join('\n')

// Both reservations bind the exact native timestamp to the single action
// aliased as a. The first eight parameters match openingProof in both.
export function privateProductOpening(wa: boolean) {
  return `${openingProof(wa, `and m.created_at=a.inbound_at and c.last_message_at=m.created_at and c.last_snippet=m.body ${wa ? waProof : messengerProof}`)}
        and exists (select 1 from public.inbox_ai_agent_config where business=$8 and mode='live' and killed_at is null
          and channels->$7::text='true'::jsonb and updated_at<=a.created_at)
        and not exists (select 1 from public.inbox_call_outcomes where thread_key=$5)
        and not exists (select 1 from public.inbox_autopilot_config where business_code=$8 and enabled)
        ${noAutopilot}`
}
