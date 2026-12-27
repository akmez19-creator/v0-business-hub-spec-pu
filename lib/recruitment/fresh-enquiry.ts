import type { Client } from 'pg'
import { AUTOPILOT_BUSINESSES } from '@/lib/inbox-autopilot/contract'
import type { Settings, Slot } from './contract'
import type { Turn } from './store'
import { newRoutingTurn } from './rider-intent'
import { calendarInfo } from './private-faq'
import { payAnswer } from './questions'

// Whole, standalone follow-ups only. The caller must independently verify
// the preceding recruitment exchange. This cannot establish visit consent.
export function freshEnquiry(text:string) {
  if (!text || text.length>160 || !/^[a-zA-Z ,.?!’'\r\n-]+$/.test(text)) return null
  const s=text.toLowerCase().replace(/[ ,.?!’'\r\n-]+/g,' ').trim()
    .replace(/^(?:hi(?: there)?|hello|good morning|good afternoon|good evening) /,'')
    .replace(/^(?:please|pls|plz) /,'').replace(/ (?:please|pls|plz|thanks|thank you)$/,'')
  if (/^(?:when (?:is|will be) (?:the |your )?(?:next )?(?:rider )?interview|(?:are there|do you have) (?:any |more |any more )?(?:open |available )?interview (?:dates|slots|times)(?: available)?|(?:can|could|may) i (?:come for|have|attend|get) an interview|(?:is there|do you have) (?:a|an|another) (?:new |next )?interview (?:slot|date|time))$/.test(s)) return 'interview'
  const interest=/^(?:(?:i m|im|i am|am) )?(?:still )?interested(?: in (?:the |this )?(?:rider |delivery )?(?:job|role|position))?$/
  if (interest.test(s) || /^(?:any (?:news|update|updates) (?:on|about) my (?:rider )?application|i (?:want|would like) to continue my (?:rider )?application)$/.test(s)) return 'interest'
  if (/^(?:(?:i m |im |i am )?interested )?(?:(?:can|may|could) i (?:have|get) |(?:(?:can|could) you )?(?:send me|give me|inbox me) )?(?:more |some |further )?(?:information|info|details)(?: (?:on|about|for) (?:the |this )?(?:delivery |rider )?(?:job|role|position|work))?$/.test(s)) return 'details'
  return null
}

export function enquiryAnswer(turn:Turn,settings:Settings,diary:Slot[],next:string) {
  if (!settings.faq || !newRoutingTurn(turn.received)) return null
  const topic=freshEnquiry(turn.body)
  if (!topic) return null
  if (topic==='interview') {
    const dates=calendarInfo(settings,diary)
    return dates ? dates+' This isn’t a booking. '+next : null
  }
  if (topic==='interest') return 'Thanks for following up on your rider application. '+next
  const rate=payAnswer(settings.rate,'own','en')
  return 'Riders deliver parcels to customers.'+(rate?' '+rate:'')+
    ' We accept full-time and part-time applications. We confirm parcel collection details at the interview. '+next
}

type Incoming={channel:string,owner:string,contact:string,previous:string,previous_id:string,id:string,body:string,created_at:Date}

// A generic "more details" after a staff receipt cannot establish a job
// enquiry alone. Reconstruct the applicant's prospective turn in memory
// and require the same original exchange that the sender will later verify.
export async function staffEnquiry(db:Pick<Client,'query'>,m:Incoming) {
  if (m.channel!=='whatsapp' || m.previous!=='Will get back to you' ||
      !newRoutingTurn(m.created_at) || !freshEnquiry(m.body)) return false
  const business=Object.values(AUTOPILOT_BUSINESSES).find(b=>b.phoneNumberId===m.owner)
  if (!business) return false
  const {rows}=await db.query<Turn & {applicant_id:string}>(`select t.*,t.reason as "storedReason"
    from recruitment.applicants a join recruitment.turns t on a.id=t.applicant_id
    where a.business=$1 and a.channel='whatsapp' and t.channel=a.channel and a.contact=$2
    and a.stage='new' and a.slot_id is null and a.details='' and a.owner_id is null and a.owner_name is null
    order by t.received desc,t.inbound_id desc limit 3`,[business.code,m.contact])
  if (rows.length!==2 || rows[0].applicant_id!==rows[1].applicant_id) return false
  const latest:Turn={inbound_id:m.id,received:m.created_at,body:m.body,restricted:false,reason:null,
    resolved:false,status:null,claimed:null,sent_at:null,reply:null,outbound_id:null,acknowledged:false}
  const {channelHistory}=await import('./channel-history')
  await channelHistory(db,new Map([[rows[0].applicant_id,[latest,...rows]]]))
  return latest.receivedApplication?.kind==='staffEnquiry' && rows[0].team?.id===m.previous_id
}
