import { zoneForLocality } from '../ads-region-zones'
import { todayInMauritius } from '../business-date'
import type { Turn } from './store'

const greeting='Hello! Can I get more info on this?'
const opening='Thanks for getting in touch about rider recruitment. Do you have your own vehicle? Which town or village do you live in?'
const homeLicence='Thanks for the details. Which town or village do you live in? Do you have a valid driving licence?'
const repeated='Thanks for the details. Do you have your own vehicle? Which town or village do you live in?'
const town=(s?:string)=>!!s && !/^(?:fuel|modern)$/i.test(s) && !!zoneForLocality(s)

// The caller rechecks the original channel, control settings and ownership.
// Match the entire pending message. Never turn a question or current location
// into an application fact, a promised shift or an interview acceptance.
export function intakeFollowup(history:Turn[],count:number):string|null {
  const [last,prior]=history
  if ((count!==1 && count!==2) || last?.privateProof!=='text' || last.status || history[count]?.status!=='sent' ||
      history.some(t=>t.team || t.reason || t.acknowledged || t.restricted || t.resolved || t.unsafeHistory ||
        t.reviewProof==='failed' || t.correctedAnswer)) return null
  const start=history[history.length-1]
  if (start.body!==greeting || start.reply!==opening || start.status!=='sent') return null
  const text=last.body.trim().replace(/\s+/g,' ')
  if (count===2) {
    if (history.length!==4 || prior.status || history[2].reply!==repeated ||
        !/^(?:i )?am buying a brand new car (?:in )?20\d\d[.!]?$/i.test(history[2].body.trim()) ||
        !/^(?:i )?am interested (?:in joining|to join) your team[.!]?$/i.test(prior.body.trim()) ||
        !town(/^(?:i )?am in ([a-z '-]{2,45})[.!]?$/i.exec(text)?.[1])) return null
    return 'Thanks for your interest. Do you already have a vehicle you can use for deliveries, or are you planning to start once you get the new car?'
  }
  if (history.length===2) {
    const lines=last.body.trim().split(/(?:\r?\n)+/).map(line=>line.trim().replace(/ +/g,' '))
    if (lines.length!==4 || !/^do you have (?:a )?part[ -]time job\?$/i.test(lines[0]) ||
        !/^saturday and sunday free$/i.test(lines[2])) return null
    const hours=/^monday to friday (?:i )?am free as from ([1-9]|1[01]) ?am to ([1-9]|1[01]) ?am and afternoon as from (?:[1-9]|1[01]) ?pm$/i.exec(lines[1])
    const since=/^yes i have my own car and (?:a )?valid driving licen[cs]e since ((?:19|20)\d{2})[.!]?$/i.exec(lines[3])
    if (!hours || Number(hours[1])>=Number(hours[2]) || !since || since[1]>todayInMauritius().slice(0,4)) return null
    return 'Yes, we accept part-time rider applications. Thanks for sharing your availability. We can’t promise specific shifts. Which town or village do you live in?'
  }
  if (history.length===3 && prior.reply===homeLicence) {
    const first=/^i have my own car[.,] (?:i )?am at ([a-z '-]{2,45})[.!]?$/i.exec(prior.body.trim())?.[1]
    const second=/^yes[.,] (?:i )?am at ([a-z '-]{2,45})[.!]?$/i.exec(text)?.[1]
    if (town(first) && town(second) && first?.toLowerCase()!==second?.toLowerCase())
      return 'Just to clarify your home address, which town or village do you live in?'
  }
  if (history.length===5 && prior.reply===repeated && text==='??' &&
      /^(?:and )?i want to have information how does this work[.?]?$/i.test(prior.body.trim()) &&
      !history[2].status && !history[3].status &&
      /^yes i do have a car[.!]?$/i.test(history[2].body.trim()) &&
      town(/^living in ([a-z '-]{2,45})[.!]?$/i.exec(history[3].body.trim())?.[1])) {
    const complete=last.reviewProof==='registered' || last.reviewProof==='direct'
    return 'Riders deliver parcels to customers. '+(complete
      ? 'Do you have a valid driving licence?' : 'Would you like to continue your rider application?')
  }
  return null
}
