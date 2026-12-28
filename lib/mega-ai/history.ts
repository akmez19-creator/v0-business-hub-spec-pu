import 'server-only'
import { randomBytes } from 'node:crypto'
import type { Client } from 'pg'
import { AI_AGENT_BUSINESSES } from '@/lib/inbox-ai-agent/contract'
import { CHANNEL_REVIEW, FOLLOWUP, LIVE_OPENING, PRIVATE_REVIEW, RECHECK, RECHECK_QUOTE, WAITING, attachmentHold } from '@/lib/recruitment/pending'

export type HistoryRow={key:string,text:string,source:'sales'|'rider',held:boolean}
const limit=2000
// Only comparable inside this server process. No persistent identifier.
const salt=randomBytes(32).toString('hex')
const scopes=AI_AGENT_BUSINESSES.flatMap(({code,pageId,phoneNumberId})=>[
  {business:code,channel:'messenger',owner:pageId},
  {business:code,channel:'whatsapp',owner:phoneNumberId},
])

// Whole phrases only. Reject an unknown word instead of deleting it and
// accidentally converting "I want two <product>" into "I want two".
const vocabulary=`
  hello hi hey there good morning afternoon evening thank thanks you please pls plz kindly yes no not never dont don t
  i we me my your our wish am im m ll d have has do does is it are was need would like want take get may can could will
  buy order orders ordered purchase place send sell selling receive received deliver delivery deliveries delivered for with
  one two three four five six seven eight nine ten another of these those them this that some any a an the in on at
  and or but also now still only as to be being become becoming how what where which when much many there available
  availability more information info details about interested interest asking enquiring inquiring did looking seen saw
  ad advert advertisement post vacancy vacancies position hiring recruitment recruiting recruit application apply join job jobs
  work working team company employment driver drivers rider riders contractor contractors courier couriers partner partners accept transport own valid driving license
  licence car van vehicle motorcycle moto motorbike scooter bike full part time weekend weekends pay paid per each successful
  products product items item pieces units price cost stock offer discount voucher coupon b g glue nail free fan fans portable
  humidifier tape wallet wallets helmet tools add cart shipping fee charge cash package parcel parcels existing current previous
  cancel change amend track status wrong refund return exchange new called call here today tomorrow now
  bonjour bonsoir bonjour merci svp oui non je j ai voudrais veux aimerais souhaite peux puis avoir acheter commander
  prends prendre un une deux trois quatre cinq six sept huit neuf dix de des du le la les pour au sur ce cet cette ces
  et ou en savoir plus sujet suis par cherche recherche interesse interessee emploi travail travailler comme devenir faire etre coursier coursiers coursiere je peux travaille
  candidature recrutement embauche recrutez recrute poste contrat contratant chauffeur livreur livreurs contracteur sous traitant
  postuler livraison livraisons vous votre vos mon ma mes voiture vehicule permis temps plein partiel produit produits
  commande colis prix remboursement echange mauvais annuler est que combien disponible pas s il vous plait
  bonzur bonzour mo pe pou rod roder travay kouma kom bizin envi anvi oule ti kontan vinn vin fer zot ou ar avek ek
  livrezon livreur kontrakter kontrakteur permi veyikil loto interese enn ene de trwa kat sink pran aste pri ki
  komann komand anile kansel kot kan eski kapav ena pa sa ladan detay lor plis bon bnjr
`.trim().split(/\s+/)

// The native message must match its private business, owner, sender, id
// and text. The ledger keys are unique per source. EXISTS cannot multiply
// a turn, even if a transcript contains duplicate provider events.
const historySql=String.raw`
  with scope as (
    select * from jsonb_to_recordset($3::jsonb) as s(business text,channel text,owner text)
  ), changes as materialized (
    select x.phone_number_id,x.wa_id,coalesce(x.raw#>>'{edit,original_message_id}',
      x.raw#>>'{revoke,original_message_id}',x.raw#>>'{revoke,message_id}') as target
    from public.whatsapp_messages x
    where x.type in ('edit','revoke') and x.created_at >= $1
  ), excluded as materialized (
    select thread_key from public.inbox_ai_agent_thread_controls where paused
    union all select thread_key from public.inbox_ai_agent_actions where flagged_at is not null
  ), candidates as materialized (
    select 'sales' as source,a.created_at as stamp,a.thread_key as thread,a.inbound_message_id as mid,
      a.customer_text as body,a.decision='held' as held,s.*,split_part(a.thread_key,':',3) as contact
    from public.inbox_ai_agent_actions a join scope s using (business,channel)
    where a.created_at >= $1 and a.created_at < $2 and a.decision in ('held','sent','watched')
      and a.flagged_at is null and coalesce(a.reason,'') not in ('agent_has_it','paused_by_agent','attachment_unread')
      and not exists (select 1 from recruitment.turns t where t.channel=a.channel and t.inbound_id=a.inbound_message_id)
    union all
    select 'rider',t.received,s.channel||':'||s.owner||':'||p.contact,t.inbound_id,t.body,
      t.status is null and t.reason is not null,s.*,p.contact
    from recruitment.turns t join recruitment.applicants p on p.id=t.applicant_id and p.channel=t.channel
    join scope s on s.business=p.business and s.channel=p.channel
    where t.received >= $1 and t.received < $2 and not t.restricted and not t.resolved
      and t.inbound_id not like 'followup:%'
      and (t.status='sent' or (t.status is null and t.claimed is null and t.sent_at is null
        and t.outbound_id is null and t.reply is null and coalesce(t.reason,'')<>all($6::text[])))
  ), phrases as (
    select c.* from candidates c
    where c.contact ~ '^[0-9]{5,30}$' and c.thread=c.channel||':'||c.owner||':'||c.contact
      and c.mid<>'' and c.mid not like 'local-%'
      and length(c.body) between 1 and 160 and c.body ~ '[a-zA-Z0-9]'
      and c.body !~ '[^a-zA-ZàâçéèêëîïôùûüÀÂÇÉÈÊËÎÏÔÙÛÜ0-9 .,?!’''-]'
      and c.body !~ '[[:alnum:]]\.[[:alpha:]]' and length(regexp_replace(c.body,'[^0-9]','','g'))<=2
      and c.body !~* '\m(i am|im|i[''’]m) +[0-9]'
      and regexp_split_to_array(trim(regexp_replace(lower(translate(c.body,
        'àâçéèêëîïôùûüÀÂÇÉÈÊËÎÏÔÙÛÜ','aaceeeeiiouuuaaceeeeiiouuu')), '[^a-z]+',' ','g')),' +') <@ $4::text[]
      and not exists (select from excluded x where x.thread_key=c.thread)
      and not exists (select from recruitment.applicants p where p.business=c.business and p.channel=c.channel
        and p.contact=c.contact and (p.stage not in ('new','waitlist','shortlisted') or p.slot_id is not null
          or p.owner_id is not null or p.owner_name is not null or p.details<>''
          or exists(select from recruitment.turns x where x.applicant_id=p.id and (x.restricted or x.status in ('sending','unknown','failed')))))
  ), verified as (
    select c.source,c.stamp,c.mid,c.thread,c.body,c.held from phrases c
    where c.channel='messenger' and exists (
      select from public.messenger_messages m
      where m.page_id=c.owner and m.psid=c.contact and m.mid=c.mid and m.body=c.body and m.direction='in'
        and m.created_at >= $1 and m.created_at < $2
        and (c.source='sales' or date_trunc('milliseconds',m.created_at)=c.stamp)
        and m.raw#>>'{sender,id}'=m.psid and m.raw#>>'{recipient,id}'=m.page_id
        and m.raw#>>'{message,mid}'=m.mid and m.raw#>>'{message,text}'=m.body
        and not (m.raw ?| array['imported','postback','reaction','message_edit','message_reaction'])
        and not ((m.raw->'message') ?| array['attachments','reply_to','is_deleted','is_edited','edit','is_echo','quick_reply','reaction','is_forwarded'])
        and (m.attachments is null or m.attachments in ('null'::jsonb,'[]'::jsonb,'{"data":[]}'::jsonb)))
    union all
    select c.source,c.stamp,c.mid,c.thread,c.body,c.held from phrases c
    where c.channel='whatsapp' and exists (
      select from public.whatsapp_messages m
      where m.phone_number_id=c.owner and m.wa_id=c.contact and m.id=c.mid and m.body=c.body and m.direction='in'
        and m.created_at >= $1 and m.created_at < $2
        and (c.source='sales' or date_trunc('milliseconds',m.created_at)=c.stamp)
        and m.type='text' and m.media_id is null and m.raw->>'type'='text'
        and m.raw->>'id'=m.id and m.raw->>'from'=m.wa_id and m.raw#>>'{text,body}'=m.body
        and m.raw#>>'{_inbox,contentSource}'='webhook'
        and coalesce(m.raw#>>'{_inbox,provisionalTimestamp}','false')='false'
        and coalesce(m.raw#>>'{_inbox,receiptOnly}','false')='false'
        and not (m.raw ?| array['imported','context','audio','image','video','document','contacts','location','sticker',
          'revoke','reaction','edit','is_edited','interactive','button','errors','unsupported','forwarded'])
        and not exists (select from changes x where x.phone_number_id=m.phone_number_id
          and x.wa_id=m.wa_id and x.target=m.id))
  )
  select source,held,body as text,encode(sha256(convert_to($5||thread,'UTF8')),'hex') as key
  from (select *,row_number() over (partition by source order by stamp desc,mid desc,thread) as pos from verified) v
  where pos<=$7 order by source,pos`

export async function readHistory(db:Client,until:Date) {
  const from=new Date(until.getTime()-7*86400000)
  const {rows}=await db.query<HistoryRow>(historySql,[from,until,JSON.stringify(scopes),[...new Set(vocabulary),''],
    salt,[CHANNEL_REVIEW,FOLLOWUP,LIVE_OPENING,PRIVATE_REVIEW,RECHECK,RECHECK_QUOTE,WAITING,attachmentHold],limit+1])
  const sales=rows.filter(r=>r.source==='sales'),rider=rows.filter(r=>r.source==='rider')
  return {sales:sales.slice(0,limit),rider:rider.slice(0,limit),salesLimited:sales.length>limit,riderLimited:rider.length>limit}
}
