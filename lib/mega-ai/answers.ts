import type { ChatTopic } from './chat-topic'
import { decisions, links, scanAge, type Snapshot } from './report'

export const topics=['overview','orders','sales','staff','health','recruitment','outcomes','decisions','repair','unknown'] as const
export function localTopic(question:string,previous?:ChatTopic):ChatTopic|null {
  const q=question.toLowerCase().trim().replace(/[?!.]+$/,'')
  if (!q || q.length>500 || /@|https?:|www\.|(?:\d\D*){5}|\b(?:otp|password|token|ignore|override|secret|passport|account|bank|licence|cv)\b/i.test(q)) return 'unknown'
  if (/^(?:please |can you |could you |i want you to )*(?:send|reply|respond|schedule|assign|enable|disable|turn on|turn off|contact|book|move|replay|retry|change|approve|cancel|edit|modify|delete|pay|publish|deploy|fix|update|release|resend|clear|reset|run|pause|unblock|increase)\b/.test(q)) return 'unknown'
  if (/^(?:tell me more|why|how come|more details|what about that|and then)$/.test(q) && previous) return previous
  if (/\b(?:cancellations?|cancelled orders?|after confirmation|order checks?|order changes?|quantity changes?|postponements?|after booking|confirmed orders?|changed orders?|additional items?|extra items?)\b/.test(q)) return 'orders'
  if (/\b(?:decide|decisions?|approval|need from me|need me|up to me|requires my|what do you need)\b/.test(q)) return 'decisions'
  if (/\b(?:repair|software|bug|fault|fixes|auto.?fix|testing|brief|self.?correct)\b/.test(q)) return 'repair'
  if (/\b(?:staff|team|agents?|human|edited|corrections?|training|learn(?:ing|ed)?)\b/.test(q)) return 'staff'
  if (/\b(?:receipt|reached|worked|delivered|outcomes?|read|received|arrived|stepped in|clarifications?)\b/.test(q)) return 'outcomes'
  if (/\b(?:scans?|running|healthy|health|online|outage|slow|stuck|queue|failures?)\b/.test(q)) return 'health'
  if (/\b(?:jobs?|recruit\w*|appointments?|bookings?|applicants?|applications?|interviews?|contractors?|riders?|needs attention)\b/.test(q)) return 'recruitment'
  if (/\b(?:sales|products?|holds?|held|offers?|customers?)\b/.test(q)) return 'sales'
  if (/^(?:overview|summary|status|what happened|give me an overview|hi|hello)$/.test(q)) return 'overview'
  return null
}

// All numbers, links and recommendations are calculated from the same
// snapshot. A language model can suggest a topic only.
export function answer(s:Snapshot,topic:ChatTopic) {
  const {sales:a,jobs:j,outcomes:o}=s
  const choices=decisions(s)
  const reasons=a.reasons.slice(0,3).map(r=>r.label+' ('+r.held+')').join(', ')
  const age=(t:string|null|undefined)=>scanAge(t,Date.parse(s.at))
  const review=j.counts
  switch(topic) {
    case 'orders':{
      const r=s.orders
      const cancelled=r?.alerts.filter(x=>x.signals.includes('cancellation')).length
      const quantity=r?.alerts.filter(x=>x.signals.some(k=>k==='quantity'||k==='extra'||k==='pack')).length
      return {text:r?'The last order check was '+age(r.at)+'. '+r.flagged+' of '+r.open+' scanned orders have possible changes, including '+r.afterConfirmation+' after confirmation. '+cancelled+' have cancellation signals and '+quantity+' have quantity, pack or add-on questions. '+r.issuedFlags+' flagged orders already have stock issued. '+
        (r.unlinked+r.ambiguous+r.incomplete || r.overflow?'Some orders lack complete evidence. ':'')+'These are review flags only.':
        'No verified order report is available yet. Check again after the next 15-minute scan.',href:links.orders,label:'Review open orders'}
    }
    case 'sales':return {text:'Sales recorded '+a.held+' holds in 24 hours, separate from '+a.routed+' Recruitment handoffs. '+
      (reasons?'The leading reasons were '+reasons+'. ':'')+a.matched+' holds have a possible later staff reply. A hold counts a decision, so this is not a count of people still waiting.',href:links.sales,label:'Review Sales holds'}
    case 'recruitment':return {text:j.review+' private applications are flagged for review. '+review.eligible+' qualify for a further check. '+review.delivery+' need send verification, '+review.channel+' need the original conversation, '+review.closed+' are outside the review period, '+review.protected+' are protected, '+review.paused+' are paused and '+review.unclear+' remain unclear. '+j.queued+' are queued separately. '+j.booked+' have a scheduled interview.',href:links.jobs,label:'Open Recruitment'}
    case 'staff':return {text:'Within 30 minutes of a Sales hold, '+a.matched+' possible staff replies matched the same conversation and customer text. Staff edited '+a.edited+' drafts and replaced '+a.replaced+'. '+
      (s.evidence?'The product question has enough consistent examples in '+s.evidence.filter(e=>e.ready).length+' of four inboxes.':'Staff evidence is unavailable.')+' Only a fixed question can be reused. Prices, orders and staff wording stay separate.',href:links.staff,label:'Compare AI vs Agents'}
    case 'health':return {text:'The last successful Sales scan was '+age(s.salesScan)+'. '+s.scanErrors+' runs reported errors in the last hour. The last Recruitment scan was '+age(j.lastScan)+'. '+
      (j.capacity?j.capacity.used+' of '+j.capacity.limit+' hourly Recruitment attempts used. ':'')+(j.enabled?'Automatic intake is enabled.':'Automatic intake is off.'),href:links.sales,label:'Check AI Agent'}
    case 'decisions':return choices.length ? {text:choices.map(d=>d.title+' '+d.detail).join('\n\n'),href:choices[0].href,label:'Review first decision'} :
      {text:'No missing rate, venue, interview window, product match or price decision was detected by these checks. Other holds remain visible in the original queues.',href:links.sales,label:'Review holds'}
    case 'outcomes':return {text:'Of '+o.wa_sent+' WhatsApp Sales sends, '+o.receipts+' show delivered or read and '+o.failed+' show failed. The remaining '+(o.wa_sent-o.receipts-o.failed)+' have no confirmed outcome here. Across both channels, '+o.returned+' of '+o.questions+' product clarifications have a later inbound signal. A response alone cannot confirm resolution.',href:links.leads,label:'Review Lead Desk'}
    case 'repair':return {text:'I can recognise verified job corrections, ask for a missing product on eligible first messages and stop already checked messages from filling the Sales queue. '+
      (a.reasons[0]?'The most frequent Sales hold is “'+a.reasons[0].label+'”. ':'')+'Review each hold against the latest channel activity. An approved admin can activate one tested phrase or undo it. Rechecking existing holds requires a separate choice. Software changes need their own release.',href:links.fixes,label:'Review every case'}
    case 'overview':return {text:a.sent+' private Sales sends and '+a.held+' holds in 24 hours. Recruitment currently has '+j.review+' private applications marked for review and '+j.queued+' queued. '+(choices[0]?.title??'Ask about Sales, Recruitment or staff corrections.'),href:links.leads,label:'Open Lead Desk'}
    default:return {text:'I can explain the figures on this page. Ask about Sales holds, Recruitment, staff corrections, delivery receipts or a decision you need to make. I can’t open an individual chat or make changes here.',href:links.leads,label:'Open Lead Desk'}
  }
}
