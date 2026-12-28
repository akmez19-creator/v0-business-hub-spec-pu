import { verifiedAdTextSql } from './ad-text'

// Display only, for a WhatsApp placeholder merged with its original greeting.
// As in channel-history's receiptOpening, only a registered ad, the exact
// greeting and its own webhook are evidence. Never use this to claim a turn,
// clear a hold, authorise a reply or infer consent. The caller scopes m to
// the business number and contact and checks the entire current exchange.
export const jobReceiptOpeningSql = `
  case when m.direction='in' and m.type='unsupported' and m.status is null
    and m.body='Hello! Can I get more info on this?'
    and jsonb_typeof(m.raw)='object' and jsonb_typeof(m.raw->'_inbox')='object'
  then coalesce(m.raw->'text' in (jsonb_build_object('body',m.body),jsonb_build_object('body',m.body,'preview_url',false))
    and m.created_at=date_trunc('second',m.created_at)
    and to_jsonb(m)->>'media_id' is null and to_jsonb(m)->>'error' is null
    and (m.raw-array['_inbox','id','from','from_user_id','timestamp','type','text','referral','errors','unsupported','imported'])='{}'::jsonb
    and ((
      (${verifiedAdTextSql})
      and case when m.raw->>'timestamp' ~ '^[0-9]{10}$'
        then (m.raw->>'timestamp'=extract(epoch from m.created_at)::bigint::text or
          (m.raw#>'{errors,0,code}'='131060'::jsonb and m.raw ? 'unsupported' and
            (m.raw->>'timestamp')::bigint-extract(epoch from m.created_at) between 0 and 60))
        else false end
      and (not (m.raw ? 'imported') or m.raw->'imported'='false'::jsonb)
      and (m.raw->'_inbox')-array['contentSource','receiptOnly','provisionalTimestamp']='{}'::jsonb
      and (not (m.raw ? 'from_user_id') or jsonb_typeof(m.raw->'from_user_id') in ('string','null'))
    ) or (
      m.raw->>'type'='unsupported' and m.raw->>'id'=m.id and m.raw->>'from'=m.wa_id
      and m.ad_id=m.raw#>>'{referral,source_id}' and m.raw#>>'{referral,source_type}' in ('ad','post')
      and exists(select from recruitment.control rc where rc.singleton and rc.settings->'adIds' ? m.ad_id)
      and m.raw->'unsupported'='{"type":"unknown","raw_type":"unknown"}'::jsonb
      and jsonb_typeof(m.raw->'errors')='array' and m.raw#>'{errors,0,code}'='131060'::jsonb
      and m.raw#>'{errors,1}' is null
      and m.raw->>'timestamp'=extract(epoch from m.created_at)::bigint::text
      and m.raw->'_inbox'='{"contentSource":"webhook","provisionalTimestamp":false,"receiptOnly":false}'::jsonb
      and not (m.raw ? 'imported')
      and (not (m.raw ? 'from_user_id') or jsonb_typeof(m.raw->'from_user_id')='string')
    )),false) else false end`
