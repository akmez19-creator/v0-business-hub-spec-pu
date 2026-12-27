// WhatsApp can deliver an unavailable placeholder and the original text under
// the same ID. Only recover the webhook text for this exact registered job ad.
// Never infer the content of a missing message or an attachment. Alias: m.
export const verifiedAdTextSql = `
  m.type='unsupported' and m.raw->>'type'='text'
  and m.raw#>>'{_inbox,contentSource}'='webhook'
  and m.raw->>'id'=m.id and m.raw->>'from'=m.wa_id
  and m.raw#>>'{text,body}'=m.body and length(trim(m.body)) between 1 and 400
  and m.raw->'context' is null
  and not (m.raw ?| array['audio','image','video','document','contacts','location','sticker','revoke'])
  and m.raw#>>'{referral,source_id}'=m.ad_id
  and m.raw#>>'{referral,source_type}' in ('ad','post')
  and exists(select from recruitment.control rc where rc.singleton and rc.settings->'adIds' ? m.ad_id)
`
