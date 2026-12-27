import type { Turn } from './store'
import type { OutsideEvent } from './outside-reply'
import { isInterviewDocuments } from './invitations'
import { attachmentHold } from './pending'
import { priorStop } from './protected-input'

// Only original outbound texts with a receipt. Keep these two narrow
// exceptions out of the sender, the appointment parser and the intake.
export const outsideReceiptSql=`case when m.direction='out' and m.type='text'
  and m.ad_id is null and to_jsonb(m)->>'media_id' is null and m.id not like 'local-%'
  and coalesce(m.raw#>>'{_inbox,receiptOnly}','false')='false'
  and not (m.raw ?| array['mediaUrl','referral','errors','unsupported','forwarded','is_edited','edit','reaction','revoke'])
  then case
    when m.status='failed' and m.raw#>>'{_inbox,contentSource}'='send' and m.raw->>'localSend'='true'
      and m.raw#>>'{_inbox,receipts,failed,at}' is not null and m.raw#>'{_inbox,receipts,delivered}' is null
      and m.raw#>'{_inbox,receipts,read}' is null and (m.raw-array['localSend','_inbox'])='{}'::jsonb then 'failed'
    when m.status in ('delivered','read') and m.raw#>'{_inbox,receipts,failed}' is null
      and m.raw#>>'{_inbox,contentSource}'='webhook' and m.raw->>'to'=m.wa_id and m.raw->>'id'=m.id
      and m.raw->>'type'='text' and m.raw->'text'=jsonb_build_object('body',m.body)
      and m.raw->'context'=jsonb_build_object('id',m.raw#>>'{context,id}','from',m.wa_id)
      and (m.raw-array['_inbox','context','id','to','from','timestamp','type','text'])='{}'::jsonb
      then m.raw#>>'{context,id}' end end`

function tracked(t:Turn,e:OutsideEvent) {
  return t.status==='sent' && !!t.claimed && !!t.sent_at && !!t.outbound_id &&
    t.received<t.claimed && t.claimed<=e.created_at && e.created_at<=t.sent_at && +t.sent_at<=Date.now() &&
    e.direction==='out' && e.id===t.outbound_id && t.reply===e.body && !e.failed &&
    e.nativeText && e.delivered && e.externalProof && e.deliveryReceipt && e.plainExchange
}
function inbound(t:Turn,e:OutsideEvent) {
  return e.direction==='in' && e.id===t.inbound_id && e.body===t.body && +e.created_at===+t.received &&
    e.reviewable && e.nativeText && e.original && e.plainExchange && !e.failed && !e.quote && !e.adId
}

const day='(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)'
const alternative=new RegExp('^Can I come on '+day+'[?]$','i')
const offered=new RegExp('^You’re invited to a rider interview on '+day+', [0-9]{1,2} [A-Za-z]+ 20[0-9]{2}, [0-9]{2}:[0-9]{2}–[0-9]{2}:[0-9]{2}\\. Come any time in that window\\.$')

// A direct answer about a different day is not acceptance of the original
// invitation. Display that a reply was delivered, with no calendar changes.
function dateAnswered(turns:Turn[],rows:OutsideEvent[]) {
  const [q,prior]=turns,[yes,invite,request,reply]=rows
  const asked=q.body.trim().match(alternative)
  if (!asked || !prior || prior.body.trim().toLowerCase()!=='yes' || !inbound(prior,yes) ||
      !tracked(prior,invite) || prior.sent_at!>=q.received || !inbound(q,request) ||
      q.status || q.claimed || q.reply || q.outbound_id || q.sent_at || q.resolved ||
      q.team?.id!==reply.id || !q.team.delivered || +q.team.at!==+reply.created_at ||
      !/^yes sure[.!]?$/i.test(reply.body!.trim()) || reply.failed || !reply.externalProof ||
      (!(reply.plainExchange && reply.nativeText) && reply.outsideReceipt!==request.id) ||
      turns.some((t,i)=>t.reason || t.storedReason || t.resolved || (i && t.team) ||
        (t.status && t.status!=='sent') || priorStop(t.body))) return false
  const lines=invite.body!.split('\n')
  const dayOffered=lines[2]?.match(offered)?.[1]
  return lines.length===6 && /^Thanks, we’ve received your application here in the chat\. I’ve noted that you’re looking for (?:full|part)-time work\.$/.test(lines[0]) &&
    !lines[1] && !!dayOffered && asked[1].toLowerCase()!==dayOffered.toLowerCase() &&
    /^Made By Moris Office, La Marie(?: · https:\/\/(?:maps\.app\.goo\.gl|(?:www\.)?google\.com)\/\S+)?$/.test(lines[3]) &&
    isInterviewDocuments(lines[4],'en') && lines[5]==='Can you attend? Reply YES to confirm.'
}

// The failed attempt remains on file. Only a tracked, delivered replacement
// addressing the same licence and vehicle application establishes an answer.
function replacement(turns:Turn[],rows:OutsideEvent[]) {
  const [q,g]=turns,[first,request,failed,reply]=rows
  if (turns.length!==2 || g.body!=='Hello! Can I get more info on this?' || first.body!==g.body ||
      first.direction!=='in' || !first.adId || first.id!==g.inbound_id || +first.created_at!==+g.received ||
      !(first.receiptOpening || first.registered && first.nativeText) || !first.reviewable || first.failed ||
      g.status || g.claimed || g.sent_at || g.reply || g.team || g.outbound_id ||
      [g.reason,g.storedReason].some(r=>r && !(r===attachmentHold && first.receiptOpening)) ||
      q.reason || q.storedReason || q.resolved || !inbound(q,request) || !tracked(q,reply) ||
      !q.team || q.team.id!==failed.id || +q.team.at!==+failed.created_at || q.team.delivered ||
      failed.direction!=='out' || !failed.failed || failed.outsideReceipt!=='failed' ||
      !failed.externalProof || failed.created_at>=q.claimed! || priorStop(q.body)) return false
  const location=/^Thanks for sharing your location in ([a-z ]{3,48}) and your licence details\. For the delivery contractor role, would you use your own car or motorbike, and are you available full-time\?$/i.exec(failed.body!)?.[1]
  const home=/^[a-z'-]{2,32} *\r?\n\.?from ([a-z])\.([a-z]+)\r?\nvalid driving licen[cs]e\.\.car,moto\r?\ncall if (?:u|you) need +rider\. [0-9]{8}$/i.exec(q.body.trim())
  if (!location || !home || !location.toLowerCase().startsWith(home[1].toLowerCase()) ||
      !location.toLowerCase().endsWith(' '+home[2].toLowerCase())) return false
  return reply.body==='Hi! Thanks for sharing your licence details and letting us know you’re in '+location+'. Would you be using your own car or motorbike for deliveries, and are you looking for full-time or part-time work?'
}

export function outsideConfirmation(turns:Turn[],events:OutsideEvent[],tail:number) {
  const last=turns[0],out=events[tail]
  if (!last?.team || last.team.form || !out?.deliveryReceipt || !out.delivered || out.failed ||
      out.direction!=='out' || out.channel!=='whatsapp' || events[tail+1]?.app===out.app ||
      +out.created_at>Date.now() || tail<3 || turns.some(t=>t.restricted || t.unsafeHistory ||
        t.reviewProof==='failed' || ('applicant_id' in t && t.applicant_id!==out.app) ||
        ('channel' in t && t.channel!=='whatsapp'))) return false
  const rows=events.slice(tail-3,tail+1)
  if (new Set(rows.map(e=>e.id)).size!==4 || +out.created_at-+rows[0].created_at>=86400000 ||
      rows.some((e,i)=>e.app!==out.app || !e.id || e.id.startsWith('local-') || !e.intact ||
        e.channel!=='whatsapp' || !e.available || !e.body || (i && rows[i-1].created_at>=e.created_at))) return false
  return dateAnswered(turns,rows) || (events[tail-4]?.app!==out.app && replacement(turns,rows))
}
