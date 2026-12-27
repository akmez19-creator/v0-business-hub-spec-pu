// The viewer can show more kinds of media than the automatic path may
// ignore. No URL, media ID, filename or bytes are needed by the model.
export const whatsappUpload=`coalesce(m.direction='in' and m.type in ('document','image')
  and m.status is null and m.ad_id is null and m.raw->>'type'=m.type and m.raw->>'id'=m.id
  and m.raw->>'from'=m.wa_id and to_jsonb(m)->>'error' is null
  and m.raw->>'timestamp'=extract(epoch from m.created_at)::bigint::text
  and m.created_at=date_trunc('second',m.created_at) and m.id not like 'local-%'
  and m.raw->'_inbox'='{"contentSource":"webhook","provisionalTimestamp":false,"receiptOnly":false}'::jsonb
  and (not (m.raw ? 'from_user_id') or jsonb_typeof(m.raw->'from_user_id')='string')
  and (m.raw-array['_inbox','id','from','from_user_id','timestamp','type',m.type::text])='{}'::jsonb
  and to_jsonb(m)->>'media_id' ~ '^[0-9]+$'
  and to_jsonb(m)->>'media_id'=m.raw->(m.type::text)->>'id'
  and ((m.type='image' and nullif(m.body,'') is null
    and (m.raw->'image')-array['id','mime_type','sha256']='{}'::jsonb)
    or (m.type='document' and (nullif(m.body,'') is null or m.raw#>>'{document,filename}'=m.body)
      and (m.raw->'document')-array['id','mime_type','sha256','filename']='{}'::jsonb
      and m.raw#>>'{document,mime_type}' in ('application/pdf','application/msword',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document','image/jpeg','image/png'))),false)`

export const messengerUpload=`coalesce(direction='in' and nullif(body,'') is null and mid not like 'local-%'
  and raw#>>'{sender,id}'=psid and raw#>>'{recipient,id}'=page_id and raw#>>'{message,mid}'=mid
  and raw->>'timestamp'=floor(extract(epoch from created_at)*1000)::bigint::text
  and (raw-array['sender','recipient','timestamp','message'])='{}'::jsonb
  and (raw->'message')-array['mid','attachments']='{}'::jsonb
  and raw#>>'{message,attachments,0,type}' in ('image','file')
  and raw#>'{message,attachments,1}' is null
  and raw#>>'{message,attachments,0,payload,url}' like 'https://%'
  and (raw#>'{message,attachments,0}')-array['type','payload']='{}'::jsonb
  and (raw#>'{message,attachments,0,payload}')-array['url']='{}'::jsonb
  and to_jsonb(m)->'attachments'=raw#>'{message,attachments}',false)`
