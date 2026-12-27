import type { Turn } from './store'
import type { Settings, Slot } from './contract'
import { maxWait, PRIVATE_REVIEW, attachmentHold, CHANNEL_HELD, CHECKED, FOLLOWUP_HELD } from './pending'
import { interviewConfirmation, offeredInterview } from './invitations'
import { isWorkRegionAcknowledgement, withWorkRegionPrompt, workRegions } from './work-regions'
import type { PrivateEvent } from './private-history'
import { possiblePurchase } from './customer-request'
import { priorStop } from './protected-input'
import { calendarInfo, privateFaq } from './private-faq'
import { payAnswer } from './questions'
import { zoneForLocality } from '../ads-region-zones'
import { reviewAfterReply } from './follow-up-replies'

const holds=new Set([attachmentHold,CHECKED,FOLLOWUP_HELD,CHANNEL_HELD])
const normalize=(v:string)=>v.trim().replace(/\s+/gu,' ')
const workPattern='Thanks for the details. Do you have a valid driving licence? Are you looking for full-time or part-time work?'
const role='Thanks for the details. Do you have your own vehicle? Which town or village do you live in?'
const office='You can reach our recruitment team right here in this chat. I don’t have a verified phone number to share. I’ve noted your request for the team.'
const january='Eski ou pe demann si ou kapav vinn pou interview an zanvie kan ou gagn ou moto? Mo pa finn rezerv okenn plas pou ou.'
const callback='I understand you’d like to know the part-time hours before applying. I don’t have a confirmed shift time to share yet. You’re welcome to check back here before deciding.'

// Only closed sets of non-booking answers can use this check. It is never
// evidence of a licence, an application fact, a work assignment or consent.
function question(turns:Turn[],count:number) {
  const [last,prior,before]=turns, prompt=turns[count]?.reply
  if (!prompt || count<1 || count>3) return
  const text=normalize(last.body)
  // A question and the answers to both parts of the opening prompt
  // sometimes arrive separately. A town here is never a route request.
  if (count===3) {
    const home=/^i live (?:at|in) ([\p{L} .’'-]{2,60})[.!]?$/iu.exec(text)?.[1]
    if (turns.length===4 && prompt==='Thanks for getting in touch about rider recruitment. Do you have your own vehicle? Which town or village do you live in?' &&
        /^how much (?:we are|are we|am i|do (?:we|i) get) paid per (?:successful )?delivery *[?.!]?$/i.test(normalize(before.body)) &&
        /^yes[,.]? (?:i have|i['’]ve|i own) my own (?:car|van|motorcycle|bike|vehicle)[.!]?$/i.test(normalize(prior.body)) &&
        home && zoneForLocality(home) && !turns.some(t=>t.team || t.acknowledged)) return 'rateAndIntake'
    return
  }
  // Asking for both sets of hours does not select a schedule or answer
  // the licence question. Only the entire, standalone FAQ can qualify.
  if (count===1 && prompt===workPattern &&
      /^(?:full[ -]?time and part[ -]?time|part[ -]?time and full[ -]?time) (?:start )?(?:as )?from what time (?:till|until|to) what time(?: please| pls)?[.?]?$/i.test(text) &&
      !turns.some(t=>t.team || t.acknowledged || /interview|appointment/i.test(t.reply??''))) return 'hours'
  // A yes following an acknowledged area is not a second acceptance. Keep
  // this limited to a first-person question about the delivery role.
  if ((count===1 || /^yes[.!]?$/i.test(prior.body.trim())) && isWorkRegionAcknowledgement(prompt) &&
      /^what (?:type of |kind of )?(?:products?|items?|parcels?) (?:(?:do )?i (?:need|have) to|will i) deliver(?: as a rider)?[.?]?$/i.test(text) &&
      /^yes[.!]?$/i.test(turns[count+1]?.body.trim()??'') &&
      turns[count+2]?.reply?.includes('You’re invited to a rider interview on ') &&
      workRegions(turns.slice(count,count+2)).length) return 'bookedContents'
  if (count===1 && /^(?:which |what )?(?:work )?(?:region|area)s?[.?]?$/i.test(text) &&
      /^how much per (?:parcel|delivery)\??$/i.test(normalize(prior.body)) &&
      /^For rider recruitment with your own vehicle, the rate is Rs \d{1,4} per successful customer delivery\.$/.test(prompt) &&
      !before?.status && /^have my job[.!]?$/i.test(before?.body.trim()??'') &&
      !turns[3]?.status && /^part[ -]?time[.!]?$/i.test(turns[3]?.body.trim()??'') &&
      turns[4]?.reply==='Thanks for the details. Are you looking for full-time or part-time work?') return 'area'
  if (count===2 && prompt===january && /^ok(?:ay)?[.!]?$/i.test(prior.body.trim()) &&
      /^alr(?:ight)?[.!]?$/i.test(text) && /^akoz m moto pu vin[.!]?$/i.test(normalize(before.body)) &&
      !turns[3]?.status && /^m kav vin ar jan svp[.?]?$/i.test(normalize(turns[3]?.body??'')) &&
      !turns[4]?.status && /^(?:nn|non)[.!]?$/i.test(turns[4]?.body.trim()??'') &&
      turns[5]?.reply?.includes('You’re invited to a rider interview on ')) return 'january'
  if (count===1 && /^\?{1,3}$/.test(text) && prompt===role &&
      /^(?:and )?(?:i want to have information |can you explain )?how does (?:this|it) work[.?]?$/i.test(normalize(prior.body))) return 'role'
  if (count===1 && /^yes[.!]?$/i.test(text) && prompt===workPattern && before?.reply===prompt &&
      /^i (?:do )?have a valid driving licen[cs]e[,.]? (?:both (?:times?|options) suit me|either (?:one )?works for me)[.!]?$/i.test(normalize(prior.body))) return 'flexible'
  if (count===1 && prompt===office && before?.reply?.includes('You’re invited to a rider interview on ') &&
      /^(?:can|may|could) i (?:come|attend) earlier(?: (?:like|at|around) (?:0?[1-9]|1[0-2]) ?(?:am|pm))?\??$/i.test(text)) return 'arrival'
  if (prompt===callback && (count===1 || /^ok(?:ay)?[.!]?$/i.test(prior.body.trim())) &&
      /^(?:if ever you know the time )?(?:can|could) you (?:plz |please |pls )?(?:reach out to me|let me know|message me|call me)(?: when you know the time)?[.?!]?$/i.test(text)) return 'callback'
  if (prompt.startsWith('For rider recruitment with your own vehicle, the rate is ') &&
      (count===1 || /^yes my private car[.!]?$/i.test(prior.body.trim())) &&
      /^is it foodstuff or (?:ordered )?parcel delivery[.?!]?$/i.test(text)) return 'contents'
  if (prompt==='Thanks for the details. Which town or village do you live in?' &&
      (count===1 || !!zoneForLocality(prior.body.trim().replace(/[.!]$/,''))) &&
      /^(?:could|can) we negotiate (?:rs\.? ?)?\d{1,4} per delivery *\?$/i.test(text)) return 'negotiation'
}
// These answers depend on earlier facts. Do not fall back to a generic
// reply to the final "Yes" or town if the original exchange has changed.
export function needsRoutineProof(turns:Turn[]) {
  const kind=question(turns,turns.findIndex(t=>t.status==='sent'))
  return kind==='flexible' || kind==='rateAndIntake'
}
export type RoutineQuestion={kind:NonNullable<ReturnType<typeof question>>,count:number}

// Require the whole application to match the original channel. An old
// tracked greeting can cross a second incoming line during transmission.
// Match the actual sent message by ID, text and claim time rather than
// interpreting its position alone as a later staff takeover.
export function verifiedRoutineQuestion(turns:Turn[],events:(PrivateEvent & {receiptOpening?:boolean})[],sender?:string,scheduled=false):RoutineQuestion|undefined {
  const count=turns.findIndex(t=>t.status==='sent')
  const kind=question(turns,count)
  if (!kind || scheduled!==(kind==='bookedContents') || !events.length || turns.length>12) return
  const head=turns[0], latest=events.at(-1)!, now=Date.now()
  if (latest.channel!=='whatsapp' || latest.id!==head.inbound_id || +head.received>now ||
      now-+head.received>=maxWait || +head.received-+turns[count-1].received>900000) return
  const source=turns[count], prompt=events.at(-count-1)
  if (!prompt || prompt.id!==source.outbound_id || !source.sent_at ||
      source.sent_at>=turns[count-1].received || +head.received-+source.sent_at>=86400000) return
  // For a booked visit the original form may precede the invitation,
  // confirmation and region acknowledgement. Verify those later turns
  // independently even when the original staff receipts are proven.
  const receiptIndex=scheduled ? count+2 : count
  const receipts=(kind==='negotiation' || scheduled) && turns[receiptIndex]?.staffReceipts
  const form=receipts && turns.at(-1)?.team
  if ((kind==='negotiation' || receipts) && !(receipts && receipts.length===2 && form && form.form && form.delivered &&
      turns.length===receiptIndex+2 && events.length===count+(scheduled?10:6))) return
  const start=receipts ? 5 : 0
  // The receipt verifier has already proved the ad, questionnaire, form
  // and both acknowledgements. Never accept a quote to a different sender.
  const known=new Set([prompt.id])
  if (form) known.add(form.id)
  const ids=new Map(events.map(e=>[e.id,e]))
  if (ids.size!==events.length || events.some((e,i)=>!e.id || e.id.startsWith('local-') || e.app!==latest.app ||
      e.channel!=='whatsapp' || !e.unowned || !e.intact || e.failed || e.verifiedMedia || !e.body?.trim() ||
      e.verifiedMessengerQuote || (i>0 && events[i-1].created_at>=e.created_at) ||
      +latest.created_at-+e.created_at>=7*86400000)) return
  const checked=new Set<string>()
  for (const [i,t] of turns.entries()) {
    const e=ids.get(t.inbound_id)
    if (!e || checked.has(e.id) || e.direction!=='in' || e.body!==t.body || +t.received!==+e.created_at ||
        ('channel' in t && t.channel!==e.channel) || ('applicant_id' in t && t.applicant_id!==e.app) ||
        (i>0 && t.received>=turns[i-1].received) || t.restricted || t.resolved || t.unsafeHistory ||
        t.reviewProof==='failed' || possiblePurchase(t.body) ||
        (!(i===0 && (kind==='contents' || kind==='bookedContents')) && !(i===1 && kind==='area') && priorStop(t.body.normalize('NFD').replace(/\p{M}/gu,'').replace(/[^a-zA-Z0-9]+/g,' '))) ||
        /\b(?:refund|order|sales|my package|complaint|delivery date|do not reply|don['’ ]?t reply|dont contact)\b/i.test(t.body)) return
    checked.add(e.id)
    if (!receipts || i<receiptIndex) {
      // A duplicate ad callback may keep the placeholder type. Require
      // the verified registered greeting, never use it as a new answer.
      const restored=i===turns.length-1 && i>=count && e.receiptOpening &&
        e.originalType==='unsupported' && e.body==='Hello! Can I get more info on this?' &&
        !e.quote && !e.quoteSender && !e.original && !e.plainExchange
      if (!e.reviewable || (!restored && (!e.nativeText || e.recoveredText || e.originalType!=='text'))) return
      if (e.quote) {
        // In older intake answers accept a native quote only to the
        // immediately preceding tracked question, proven below as well.
        const earlier=i>=count && ['flexible','role','arrival','january','rateAndIntake'].includes(kind) &&
          turns[i+1]?.status==='sent' && turns[i+1].outbound_id===e.quote &&
          events[events.indexOf(e)-1]?.id===e.quote
        const pending=i<count && known.has(e.quote) && (kind==='rateAndIntake' || receipts && i===0)
        if (scheduled || !(earlier || pending) || !sender || e.quoteSender!==sender ||
            e.original || e.registered || e.plainExchange) return
      } else if (!restored && (e.quoteSender || !(e.registered && i===turns.length-1 ||
          e.original && e.plainExchange && !e.registered))) return
    }
    if (t.team && !(form && t.team===form)) {
      const old=turns[i+1], out=ids.get(t.team.id)
      if (scheduled || i<=count || !out || t.team.form || !t.team.delivered || t.status ||
          old?.outbound_id!==out.id || !old.claimed ||
          +t.team.at!==+out.created_at || out.created_at<=t.received || +out.created_at-+t.received>10000 ||
          turns[i-1].received<=out.created_at) return
    }
    if (t.status) {
      const out=ids.get(t.outbound_id??'')
      if (i<count || !out || checked.has(out.id) || out.direction!=='out' || !out.nativeText ||
          !out.delivered || !out.plainExchange || out.quote || out.quoteSender || out.body!==t.reply ||
          t.status!=='sent' || !t.claimed || !t.sent_at || t.claimed<=t.received ||
          out.created_at<t.claimed || out.created_at>t.sent_at || t.reason ||
          (t.storedReason && t.storedReason!==reviewAfterReply(t.reply??'')) ||
          (t.sent_at>=turns[i-1].received && turns[i-1].team?.id!==out.id)) return
      checked.add(out.id)
    } else if (t.claimed || t.reply || t.sent_at || t.outbound_id ||
        [t.reason,t.storedReason].some(r=>r && !holds.has(r) && !(i===0 && r===PRIVATE_REVIEW))) return
  }
  if (events.slice(start).some(e=>!checked.has(e.id))) return
  return {kind,count}
}

export function routineQuestionReply(turns:Turn[],settings:Settings,diary:Slot[],booked?:Slot) {
  const proof=turns[0]?.routineQuestion
  if (!proof || !settings.faq || question(turns,proof.count)!==proof.kind) return null
  const {kind,count}=proof, prompt=turns[count].reply!
  if (kind==='bookedContents') {
    if (!booked?.end || !settings.location.trim() || Date.parse(booked.end)<=Date.now() ||
        turns[count+1].reply!==withWorkRegionPrompt(interviewConfirmation(booked,settings.location,'en'),'en') ||
        !offeredInterview(turns[count+2].reply!,[{...booked,paused:false}],settings.location)) return null
    return 'Riders deliver parcels to customers. I can’t confirm the contents of individual parcels.'
  }
  if (booked) return null
  // Match the established availability prompt so the next reply can
  // continue with weekend preferences. These times are choices only.
  if (kind==='hours') return 'I don’t have confirmed working hours for full-time riders. Part-time availability can be for specific days or times, including weekends. Which days suit you? Would you prefer 8 am to noon or the afternoon?'
  if (kind==='area') {
    if (prompt!==payAnswer(settings.rate,'own','en') || turns.some(t=>/interview|appointment/i.test(t.reply??''))) return null
    return 'Riders deliver parcels to customers. You can request the North, Centre, West, South or East, although we can’t guarantee a specific route. Which days and times suit you for part-time work, including weekends?'
  }
  if (kind==='january') {
    // The exact exchange is about January, not a YES to the earlier invitation.
    // Never promise a later opening or reserve a place on this reply.
    if (!offeredInterview(turns[5].reply!,diary.map(s=>({...s,paused:false})),settings.location)) return null
    return 'Mersi. Pena okenn rezervasion pou lemoman. Si ou anvi vinn an zanvie, reekrir nou isi kan ou pare pou nou get ki dat interview disponib.'
  }
  if (kind==='rateAndIntake') {
    const rate=payAnswer(settings.rate,'own','en')
    return rate ? rate+' Do you have a valid driving licence? Are you looking for full-time or part-time work?' : null
  }
  if (kind==='role') return 'Riders deliver parcels to customers. Would you like to continue your rider application?'
  if (kind==='flexible') return 'Thanks for clarifying that both work patterns would suit you. Which days and times are you available? We can’t guarantee a particular shift.'
  if (kind==='negotiation') {
    const rate=payAnswer(settings.rate,'own','en')
    return rate ? rate+' I can’t agree to a different rate here. Would you like to continue your application?' : null
  }
  if (kind==='arrival') {
    const original=turns[2].reply!
    if (!offeredInterview(original,diary.map(s=>({...s,paused:false})),settings.location)) return null
    return calendarInfo(settings,diary)
  }
  return privateFaq(turns.slice(0,count).reverse().map(t=>t.body).join('\n'),prompt,settings,diary)
}

// Some applicants asked about pay and hours before the intake questions,
// then deferred only the optional work region to their booked interview.
// Verify the earlier questions too. A mere courtesy never triggers this FAQ.
export function deferredRegionQuestions(turns:Turn[]) {
  if (turns.length<5 || !/^i will answer this question in the interview,? thank you[.!]?$/i.test(normalize(turns[0].body)) ||
      !turns[1].reply?.startsWith('Thanks, your rider interview is confirmed for ') ||
      !/^yes[.!]?$/i.test(turns[1].body.trim()) || !turns[2].reply?.includes('You’re invited to a rider interview on ') ||
      turns.some(t=>t.team)) return false
  const salary=turns.findIndex((t,i)=>i>3 && !t.status && /^(?:about )?(?:salary|pay)\?$/i.test(t.body.trim()))
  if (salary<4 || turns[salary-1].status ||
      !/^(?:and )?working hours for (?:a )?part[ -]?timers?\?$/i.test(normalize(turns[salary-1].body)) ||
      +turns[salary-1].received-+turns[salary].received>900000) return false
  // Do not answer again if any message after their question discussed pay
  // or shifts. Skip any other unresolved question in the same exchange.
  return turns.slice(2,salary-1).every(t=>!/[?？]/u.test(t.body) &&
    !/\b(?:salary|rs|pay|rate|hours|shift|wage|fuel)\b/i.test(t.reply??''))
}
