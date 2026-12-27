import { languages, type Lang } from './invitations'
import type { Turn } from './store'

// Preferences belong to a booked applicant. They never change a home
// locality, a booking, a rider route or an assignment.
const names={
  en:['North','Centre','West','South','East'],
  fr:['Nord','Centre','Ouest','Sud','Est'],
  mfe:['Nor','Sant','Lwes','Sid','Les'],
} as const
export type WorkRegion=typeof names.en[number]
const confirmation={
  en:'Thanks, your rider interview is confirmed for ',
  fr:'Merci, votre entretien de livreur est confirmé pour le ',
  mfe:'Mersi, ou interview pou travay livreur konfirme pou le ',
}
const prompt={
  en:'Where would you prefer to work? If you like, choose one or more of the following areas – North, Centre, West, South or East.',
  fr:'Dans quelles régions préférez-vous travailler ? Si vous le souhaitez, choisissez une ou plusieurs régions parmi le Nord, le Centre, l’Ouest, le Sud et l’Est.',
  mfe:'Si ou anvi reponn, dan ki rezion ou prefer travay? Ou kapav swazir enn ouswa plizier rezion parmi Nor, Sant, Lwes, Sid ek Les.',
}
export const workRegionPrompt=(lang:Lang)=>prompt[lang]

function confirmationLanguage(message:string) {
  const [when,...venue]=message.split('\n')
  const lang=languages.find(l=>when.startsWith(confirmation[l]))
  if (!lang || !venue.join(' ').trim() || /[?？]/u.test(venue.join(' ').replace(/https?:\/\/\S+/g,''))) return null
  // The date line and venue come from acceptedWindow. A copied question
  // alone, an invitation, or a reply with another question never qualifies.
  return /^\p{L}+,? \d{1,2} \p{L}+ \d{4}, \d{2}:\d{2}–\d{2}:\d{2}\.$/u.test(when.slice(confirmation[lang].length)) ? lang : null
}
export function withWorkRegionPrompt(message:string,language?:Lang):string {
  const lang=confirmationLanguage(message)
  return lang && (!language || language===lang) ? message+'\n\n'+prompt[lang] : message
}
export function workRegionLanguage(message:string|null|undefined):Lang|null {
  if (!message) return null
  for (const lang of languages) {
    const end='\n\n'+prompt[lang]
    if (message.endsWith(end) && confirmationLanguage(message.slice(0,-end.length))===lang) return lang
  }
  return null
}

const areas=new Map<string,WorkRegion>([
  ['north','North'],['nord','North'],['nor','North'],
  ['centre','Centre'],['center','Centre'],['central','Centre'],['sant','Centre'],
  ['west','West'],['ouest','West'],['lwes','West'],
  ['south','South'],['sud','South'],['sid','South'],
  ['east','East'],['est','East'],['les','East'],
])
// Use only behind a verified question about preferred work areas. This
// answer is neither a residential location nor acceptance of a visit.
export function intakeRegionAnswer(body:string) {
  return parse(body.trim().replace(/ in preference(?=[.!]?$)/i,''))
}
function parse(body:string):WorkRegion[]|null {
  if (body.length>180 || !/^[\p{Script=Latin} \r\n,.'’!&+/]+$/u.test(body)) return null
  const answer=body.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().replace(/\s+/g,' ').trim()
    .replace(/[.!]+$/,'').replace(/,? (?:please|pls|plz|thank you|thanks|merci|mersi|svp)$/,'')
    .replace(/^(?:thanks|thank you|merci(?: beaucoup)?|mersi)[.,!]? /,'')
  // Only a complete request to work in the named regions can use the
  // courtesy ending. A bare location or a conditional offer stays unclear.
  const request=/^je (?:souhaiterais|voudrais|aimerais|prefere) travailler dans /
  const text=request.test(answer)
    ? answer.replace(request,'').replace(/,? si (?:c['’]est|ce (?:serait|serais)|cela est) possible$/,'')
      .replace(/ et dans /g,' et ')
    : answer.replace(/^(?:i (?:would )?prefer(?: to work in)?|i['’]d prefer(?: to work in)?|my preferred work areas? (?:is|are)|je prefere(?: travailler dans)?|mo prefer(?: travay)?(?: dan)?) /,'')
  if (/^(?:all (?:five )?(?:regions|areas)|toutes les regions|tou bann rezion)$/.test(text)) return [...names.en]
  // North West could be a single location. Require a separator, never
  // choose between alternatives or use a statement about residence.
  const parts=text.split(/\s*(?:, (?:and|et|ek) |[,/&+]| (?:and|et|ek) )\s*/)
  const result:WorkRegion[]=[]
  for (const part of parts) {
    const region=areas.get(part.replace(/^(?:the |le |l['’])/,''))
    if (!region || result.includes(region)) return null
    result.push(region)
  }
  return result.length ? result : null
}

const prefix={en:'Thanks. I’ve noted your preferred work areas',fr:'Merci. J’ai noté vos préférences de travail',mfe:'Mersi. Mo finn not bann rezion kot ou prefer travay'}
const suffix={en:'This is a preference only.',fr:'Il s’agit uniquement de vos préférences.',mfe:'Sa se zis ou preferans.'}
function acknowledge(regions:WorkRegion[],lang:Lang) {
  const labels=regions.map(r=>names[lang][names.en.indexOf(r)])
  return prefix[lang]+' – '+labels.join(', ')+'. '+suffix[lang]
}
export function isWorkRegionAcknowledgement(message:string) {
  return languages.some(lang=>{
    const start=prefix[lang]+' – ',end='. '+suffix[lang]
    if (!message.startsWith(start) || !message.endsWith(end)) return false
    const regions=parse(message.slice(start.length,-end.length))
    return !!regions && acknowledge(regions,lang)===message
  })
}

type PrivateTurn=Turn & {applicant_id?:string,channel?:string}
function clean(t:PrivateTurn,source:PrivateTurn) {
  return t.applicant_id===source.applicant_id && t.channel===source.channel &&
    (!t.channel || t.channel==='whatsapp' || t.channel==='messenger') &&
    !t.reason && !t.team && !t.unsafeHistory && t.reviewProof!=='failed' && !t.restricted && !t.resolved && !!t.inbound_id
}
function tracked(t:Turn) {
  return t.status==='sent' && !!t.sent_at && t.sent_at>t.received && !!t.outbound_id && !!t.reply
}
function pending(t:Turn) {
  return !t.status && !t.claimed && !t.outbound_id && !t.sent_at && !t.reply
}

// Turns are newest first. Only an uninterrupted answer to the exact
// question can produce a draft. The caller verifies the current scheduled
// applicant, sender, latest exchange and ownership again before sending.
function preference(turns:Turn[],history:boolean) {
  const index=turns.findIndex(t=>workRegionLanguage(t.reply))
  if (index<1) return null
  const source=turns[index]
  const language=workRegionLanguage(source.reply)
  if (!language || !tracked(source) || !clean(source,source)) return null
  const ids=new Set([source.inbound_id,source.outbound_id])
  const first=turns[index-1]
  if (!(first.received>source.sent_at!) || +first.received-+source.sent_at!>=7*86400000) return null
  const regions:WorkRegion[]=[]
  for (let i=index-1;i>=0;i--) {
    const t=turns[i]
    if (!clean(t,source) || ids.has(t.inbound_id) || !(t.received>turns[i+1].received) ||
        +t.received-+first.received>60000) return null
    ids.add(t.inbound_id)
    const answer=parse(t.body)
    if (!answer || answer.some(region=>regions.includes(region))) return null
    regions.push(...answer)
    if (history && tracked(t)) {
      if (t.reply!==acknowledge(regions,language) || ids.has(t.outbound_id)) return null
      break
    }
    if (!pending(t)) return null
  }
  return {regions,draft:acknowledge(regions,language),language}
}
export function workRegionResponse(turns:Turn[]) {
  return preference(turns,false)
}
export function workRegions(turns:Turn[]):WorkRegion[] {
  return preference(turns,true)?.regions??[]
}
