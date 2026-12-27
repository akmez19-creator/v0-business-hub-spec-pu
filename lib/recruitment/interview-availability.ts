import { mauritiusNow, todayInMauritius } from '../business-date'
import type { Slot } from './contract'
import { invitation, offeredInterview, windowText } from './invitations'

// An applicant can name a preferred day well after explaining why they
// can't come. Only this complete question may bridge the longer gap.
export function requestedWindow(bodies:string[]) {
  if (bodies.length!==1 && !(bodies.length===3 &&
      /^a bit later please[.!]?$/i.test(bodies[0].trim()) &&
      /^as i am not available in the time frame provided[.!]?$/i.test(bodies[1].trim()))) return null
  const match=/^is (monday|tuesday|wednesday|thursday|friday|saturday|sunday) (morning|afternoon) possible(?: please)?[?]?$/i.exec(bodies.at(-1)!.trim().replace(/\s+/g,' '))
  if (!match) return null
  return {day:match[1][0].toUpperCase()+match[1].slice(1).toLowerCase(),period:match[2].toLowerCase()}
}

// A short reply is only meaningful immediately after a verified invitation.
// Keep it separate from requestedWindow so it never extends a split reply's
// history limit. "No Wednesday" can mean either a request or a refusal.
function singleDay(bodies:string[]) {
  if (bodies.length!==1) return null
  const line=bodies[0].trim().toLowerCase().replace(/ +/g,' ').replace(/\bwenesday\b/,'wednesday')
  const day=/^(no,? |(?:can|could|may) i (?:come|attend) (?:on )?)(monday|tuesday|wednesday|thursday|friday|saturday|sunday)(?: (morning|afternoon))?[.?!]?$/.exec(line)
  if (!day) return null
  return {day:day[2][0].toUpperCase()+day[2].slice(1),period:day[3]??'',ambiguous:day[1].startsWith('no')}
}

// The original invitation establishes the context. Only a fresh, open
// calendar window may be offered. The question itself never confirms a visit.
export function interviewAvailability(bodies:string[],previous:string,diary:Slot[],place:string,earlier:string[]) {
  const short=singleDay(bodies)
  const requested=short ?? requestedWindow(bodies)
  if (!requested) return null
  const original=offeredInterview(previous,diary.map(slot=>({...slot,paused:false})),place)
  if (original?.lang!=='en') return null
  const available=diary.filter(slot=>slot.autoInvite && !slot.paused && slot.end &&
    Date.parse(slot.start)>Date.now()+3600000 && Date.parse(slot.end)>Date.parse(slot.start) &&
    todayInMauritius(new Date(slot.start))===todayInMauritius(new Date(slot.end)))
    .sort((a,b)=>Date.parse(a.start)-Date.parse(b.start))
  const matches=available.filter(slot=>{
    const start=new Date(slot.start)
    const hour=mauritiusNow(start).getHours()
    return start.toLocaleDateString('en-GB',{timeZone:'Indian/Mauritius',weekday:'long'})===requested.day &&
      (!requested.period || (requested.period==='morning' ? hour<12 : hour>=12 && hour<18))
  })
  const next=matches[0]
  const label=[requested.day,requested.period].filter(Boolean).join(' ')
  if (short?.ambiguous) {
    const availability=next ? 'There’s an open interview on '+windowText(next,'en')+'.' :
      'I don’t have an open interview for '+label+' at the moment.'
    return 'Did you mean you’d prefer '+label+', or that you can’t attend then? '+availability+' Nothing has been booked.'
  }
  if (next && bodies.length>1 && next.id===original.slot.id) return null
  if (next && earlier.some(reply=>offeredInterview(reply,[next],place))) return null
  if (next) return 'There’s an open interview on '+label+'. Nothing has been booked yet.\n\n'+invitation(next,place,'en')
  const closed='I don’t have an open interview for '+label+' at the moment. Nothing has been booked.'
  // Only the split request explicitly asked for a later time too.
  const later=bodies.length===3 && available.find(slot=>Date.parse(slot.start)>=Date.parse(original.slot.end!) &&
    todayInMauritius(new Date(slot.start))===todayInMauritius(new Date(original.slot.start)))
  if (later && !earlier.some(reply=>offeredInterview(reply,[later],place)))
    return closed+' Here’s a later time on the original day if that helps.\n\n'+invitation(later,place,'en')
  return closed+' You can check here again for new times.'
}
