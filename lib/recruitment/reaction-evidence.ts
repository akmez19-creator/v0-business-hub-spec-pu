import type { Client } from 'pg'
import { AUTOPILOT_BUSINESSES } from '../inbox-autopilot/contract'
import { interviewConfirmation, languages } from './invitations'
import { attachmentHold } from './pending'
import { protectedInput } from './protected-input'
import type { Turn } from './store'
import { termsAcknowledgement } from './terms'

type Event = {
  app:string, channel:string, id:string, direction:string, created_at:Date, body:string|null,
  originalType:string, unowned:boolean, deliveryReceipt:boolean, intact:boolean, failed:boolean, nativeText:boolean,
  plainExchange:boolean, original:boolean, reviewable:boolean, delivered:boolean, externalProof:boolean
}

// A first enquiry and its immediate restatement can share one answer.
// This exception is only for the first vacancy enquiry on an application
// that has since received an exact booking confirmation. Check every
// native record. A missed question, takeover or a changed reply stops it.
function splitOpening(turns:Turn[],events:Event[],tail:number) {
  const last=turns[0], first=turns.at(-1), next=turns.at(-2)
  if (turns.length<4 || !first || !next || first.status || first.claimed || first.sent_at ||
      first.outbound_id || first.reply || first.reason || first.storedReason ||
      !/^do tell if you need someone to work with[- ]+any vacancy[.!]?$/i.test(first.body.trim()) ||
      !/^(?:i )?am looking for a job[.!]?$/i.test(next.body.trim()) ||
      next.reply!=='Thanks for getting in touch about rider recruitment. Do you have your own vehicle? Which town or village do you live in?' ||
      next.received<=first.received || +next.received-+first.received>60000) return false
  const target=events[tail]
  const ids=new Set([last.inbound_id])
  let cursor=tail
  const take=()=>{
    const row=events[--cursor]
    if (!row || row.app!==target.app || row.channel!=='whatsapp' || !row.unowned || row.failed ||
        !row.id || ids.has(row.id) || !row.nativeText || !row.plainExchange || !row.intact ||
        row.created_at>=events[cursor+1].created_at) return
    ids.add(row.id)
    return row
  }
  for (const t of turns.slice(1)) {
    if (t!==first) {
      const out=take()
      if (!out || out.direction!=='out' || !out.deliveryReceipt || !out.externalProof ||
          out.id!==t.outbound_id || out.body!==t.reply || !t.claimed || !t.sent_at ||
          out.created_at<t.claimed || out.created_at>t.sent_at || /[?？]/u.test(t.body)) return false
    }
    const input=take()
    if (!input || input.direction!=='in' || !input.original || !input.reviewable ||
        input.id!==t.inbound_id || input.body!==t.body || +input.created_at!==+t.received) return false
  }
  return events[cursor-1]?.app!==target.app
}

// Overview evidence only. Never convert a reaction into text, an applicant answer or consent.
export async function finishedReactions(db:Pick<Client,'query'>, histories:Map<string,Turn[]>, events:Event[]) {
  const candidates:{app:string, reaction:string, target:string}[]=[]
  for (const [i,e] of events.entries()) {
    if (e.originalType!=='reaction' || e.channel!=='whatsapp' || e.direction!=='in' || !e.unowned ||
        events[i+1]?.app===e.app || e.created_at.getTime()>Date.now()) continue
    const turns=histories.get(e.app)??[], [last,prior]=turns
    const reply=events[i-1], request=events[i-2], before=events[i-3]
    const opening=prior?.reply?.startsWith('Thanks, your rider interview is confirmed for ') && splitOpening(turns,events,i)
    if (!prior || last.inbound_id!==e.id || +last.received!==+e.created_at || last.body!=='[Attachment]' ||
        last.reason!==attachmentHold || last.status || last.claimed || last.sent_at || last.reply || last.outbound_id ||
        turns.some((t,j)=>t.team || t.restricted || t.unsafeHistory || t.resolved || t.reviewProof==='failed' ||
          ('channel' in t && t.channel!=='whatsapp') ||
          (j>0 && !(opening && j===turns.length-1) && (t.reason || t.storedReason || t.status!=='sent' || !t.outbound_id || !t.sent_at || !t.claimed ||
            !t.reply || t.claimed<=t.received || t.sent_at<t.claimed || t.sent_at>=turns[j-1].received || protectedInput(t.body))))) continue
    if (request?.app!==e.app || reply?.app!==e.app || request.direction!=='in' || !request.original ||
        !request.reviewable || request.id!==prior.inbound_id || request.body!==prior.body || +request.created_at!==+prior.received ||
        reply.direction!=='out' || !reply.delivered || !reply.externalProof || !prior.reply ||
        reply.id!==prior.outbound_id || reply.body!==prior.reply || new Set([request.id,reply.id,e.id]).size!==3 ||
        [request,reply].some(m=>!m.intact || !m.nativeText || !m.plainExchange || m.failed) ||
        (before?.app===e.app && (before.direction!=='out' || before.created_at>=request.created_at)) ||
        reply.created_at<=request.created_at || e.created_at<=reply.created_at || +e.created_at-+request.created_at>=7*86400000) continue
    candidates.push({app:e.app,reaction:e.id,target:reply.id})
  }
  const finished=new Set<string>()
  if (!candidates.length) return finished
  // Recheck the actual webhook target, not just proximity to an outgoing message.
  const b=AUTOPILOT_BUSINESSES
  const rows=await db.query(`select a.id, a.stage, a.slot_id, s.starts, s.capacity, s.paused,
      c.settings->>'location' as location, c.settings->'interviewWindows'->(s.id::text)->>'end' as ends
    from jsonb_to_recordset($1::jsonb) x(app uuid,reaction text,target text)
    join recruitment.applicants a on a.id=x.app and a.channel='whatsapp'
    join recruitment.control c on c.singleton
    left join recruitment.slots s on s.id=a.slot_id
    join public.whatsapp_messages m on m.id=x.reaction and m.wa_id=a.contact
      and m.phone_number_id=case a.business when 'MBM' then $2 else $3 end
    join public.whatsapp_messages o on o.id=x.target and o.wa_id=m.wa_id and o.phone_number_id=m.phone_number_id
      and o.direction='out' and o.status in ('delivered','read')
    where m.direction='in' and m.type='reaction' and m.status is null and nullif(m.body,'') is null
      and m.id not like 'local-%' and m.ad_id is null and m.created_at=date_trunc('second',m.created_at)
      and to_jsonb(m)->>'media_id' is null and to_jsonb(m)->>'error' is null
      and m.raw->'_inbox'='{"contentSource":"webhook","provisionalTimestamp":false,"receiptOnly":false}'::jsonb
      and (not (m.raw ? 'from_user_id') or jsonb_typeof(m.raw->'from_user_id')='string')
      and m.raw#>>'{reaction,emoji}' in ('👍','👍🏻','👍🏼','👍🏽','👍🏾','👍🏿','❤','❤️','🙏')
      and (m.raw-array['_inbox','from_user_id'])=jsonb_build_object('id',m.id,'from',m.wa_id,'type','reaction',
        'timestamp',extract(epoch from m.created_at)::bigint::text,
        'reaction',jsonb_build_object('message_id',x.target,'emoji',m.raw#>>'{reaction,emoji}'))`,
    [JSON.stringify(candidates),b.made_by_moris.phoneNumberId,b.destockage.phoneNumberId])
  for (const a of rows.rows) {
    const prior=histories.get(a.id)![1]
    if (a.stage==='new' && !a.slot_id && termsAcknowledgement(prior.body)===prior.reply) finished.add(a.id)
    if (a.stage!=='scheduled' || !a.slot_id || !a.location?.trim() || !a.starts ||
        !(Date.parse(a.ends)>+a.starts) || !/^(yes|oui|wi)[.! ]*$/iu.test(prior.body.trim())) continue
    const slot={id:a.slot_id,start:a.starts.toISOString(),end:a.ends,capacity:a.capacity,paused:a.paused,booked:1}
    if (languages.some(lang=>interviewConfirmation(slot,a.location,lang)===prior.reply)) finished.add(a.id)
  }
  return finished
}
