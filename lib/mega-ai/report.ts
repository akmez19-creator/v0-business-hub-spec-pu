import type { SalesSummary } from './sales'
import type { Desk } from '@/lib/recruitment/contract'
import { bookable } from '@/lib/recruitment/contract'

export type Evidence = { scope:string, examples:number, agents:number, conflicts:number, ready:boolean }
export type Outcomes = { questions:number, returned:number, stepped_in:number, receipts:number, failed:number, wa_sent:number }
export type Snapshot = {
  orders?:import('./order-contract').OrderReport|null
  at:string
  sales:SalesSummary
  jobs:ReturnType<typeof jobSummary>
  evidence:Evidence[] | null
  outcomes:Outcomes
  salesScan:string|null
  scanErrors:number
}
export function jobSummary(desk:Desk,now:number) {
  const privateChats=desk.applicants.filter(a=>a.channel!=='manual')
  const review=privateChats.filter(a=>a.replyState==='review')
  const counts={eligible:0,delivery:0,channel:0,protected:0,closed:0,paused:0,unclear:0}
  for (const a of review) counts[a.aiReview??'unclear']++
  const open=desk.slots.filter(s=>s.autoInvite && s.end && Date.parse(s.end)>Date.parse(s.start) && bookable(s,now) && Date.parse(s.start)>now+3600000)
  return {
    review:review.length, counts, answered:privateChats.filter(a=>a.replyState==='answered').length,
    completed:privateChats.filter(a=>a.replyState==='finished').length,
    queued:privateChats.filter(a=>a.replyState==='queued').length,
    booked:privateChats.filter(a=>a.stage==='scheduled' && a.slotId).length,
    capacity:desk.capacity, lastScan:desk.background?.lastScan, enabled:desk.background?.enabled,
    hasRate:Number.isInteger(desk.settings.rate) && desk.settings.rate>0 && desk.settings.rate<=9999,
    venue:!!desk.settings.location.trim(), open:open.length, invite:desk.settings.invite,
  }
}

export const links={
  orders:'#order-checks',
  jobs:'/dashboard/storekeeper/recruitment',sales:'/dashboard/mega-ai?view=agent',staff:'/dashboard/mega-ai?view=audit',
  fixes:'/dashboard/mega-ai?view=fixes',holds:'/dashboard/mega-ai?view=agent&decision=held',
  ads:'/dashboard/ads',products:'/dashboard/product-master',leads:'/dashboard/inbox',
}
type Decision={title:string,detail:string,href:string}
export function decisions({jobs,sales}:Snapshot) {
  const items:Decision[]=[]
  if (jobs.enabled && !jobs.hasRate) items.push({title:'What rate can riders with their own vehicle be quoted?',detail:'Confirm the rate per successful customer delivery.',href:links.jobs})
  if (jobs.enabled && jobs.invite && !jobs.venue) items.push({title:'Where should the interview take place?',detail:'Confirm the location before issuing invitations.',href:links.jobs})
  if (jobs.enabled && jobs.invite && !jobs.open) items.push({title:'When is the next open interview?',detail:'No automatic interview window starts more than an hour from now.',href:links.jobs})
  for (const row of sales.reasons) {
    const detail=row.held+' holds in 24 hours. '+row.matched+' possible staff replies.'
    if (row.reason==='unpriced') items.push({title:'Which selling prices are approved?',detail,href:links.products})
    if (row.reason==='product_unmatched') items.push({title:'Which ads still need a product match?',detail:detail+' Check the original enquiry first. A missing match can also come from a direct message.',href:links.holds})
    if (row.reason==='sales_offer_unverified') items.push({title:'Which offers need a pack size or price check?',detail:detail+' Check the offer against the linked product.',href:links.holds})
  }
  return items
}
export function minutesAgo(iso:string|null|undefined,now:number) {
  const time=Date.parse(iso??'')
  return Number.isFinite(time) ? Math.max(0,Math.floor((now-time)/60000)) : null
}
export function scanAge(iso:string|null|undefined,now:number) {
  const m=minutesAgo(iso,now)
  return m===null?'unavailable':m===0?'under 1 min ago':m+' min ago'
}
export function brief(s:Snapshot) {
  const {sales,jobs,outcomes:o}=s
  return [
    'Made by Moris · Private inbox review',s.at,
    'Evidence from the past 24 hours',
    sales.sent+' Sales sends, '+sales.held+' holds, '+sales.failed+' failed actions, '+sales.routed+' Sales decisions deferred for Recruitment.',
    ...sales.reasons.map(row=>row.held+' × '+row.label+' · '+row.matched+' possible staff replies · '+(row.edited+row.replaced)+' changes to drafts'),
    'Repeated matches indicate a pattern. They do not prove resolution.',
    o.questions+' product clarifications sent. '+o.returned+' have a recorded later inbound signal.',
    ...(s.orders?['Open order review as of '+s.orders.at,
      s.orders.flagged+' of '+s.orders.open+' scanned orders have a possible change, '+s.orders.afterConfirmation+' after confirmation. '+s.orders.unlinked+' lack a chat link. '+s.orders.ambiguous+' have ambiguous links. '+s.orders.incomplete+' have partial records.'+(s.orders.overflow?' Some orders were outside the scan.':'')]:[]),
    'Current Recruitment review',
    jobs.review+' private applicants flagged. '+jobs.counts.eligible+' eligible for another check. '+jobs.counts.delivery+' with uncertain or failed delivery history.',
    'Checks before a change',
    ...(sales.reasons.some(r=>r.reason==='sales_offer_unverified'||r.reason==='product_unmatched')?
      ['Replay an unknown item, a linked ad and a mixed job and product request. Require an exact offer before quoting. A clarification must create no order.']:[]),
    ...(jobs.review?['Compare the original messages, staff responses and current application. Recheck the invitation and explicit consent before a booking.']:[]),
    ...(s.scanErrors || sales.failed || o.failed?['Trace each failed pass or send against the original channel. Reconcile uncertain receipts before any retry.']:[]),
    'Test a queue of 500 decided messages followed by an eligible enquiry. Verify it advances without reopening the earlier decisions.',
    'Simulate a concurrent staff reply, a closed window and a duplicate event. Expect no extra send or booking.',
    'Compare new hold rates and customer responses after testing. Keep release approval separate.'
  ].join('\n')
}
