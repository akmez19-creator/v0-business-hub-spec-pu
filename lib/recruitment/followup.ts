import { zoneForLocality } from '../ads-region-zones'
import type { Turn } from './store'

// Only the complete, sent intake prompt provides this context. Keep the town
// question recognisable so a precise village can resume normal intake.
const prompts = new Map<string,'en'|'fr'|'mfe'>([
  ['Thanks for getting in touch about rider recruitment. Do you have your own vehicle? Which town or village do you live in?', 'en'],
  ['Merci de nous avoir contactés pour le recrutement de livreurs. Avez-vous votre propre véhicule ? Dans quelle ville ou quel village habitez-vous ?', 'fr'],
  ['Mersi pou ou lintere dan travay livreur. Eski ou ena ou prop veyikil? Dan ki landrwa ou reste?', 'mfe'],
])

const districts = ['Grand Port', 'Plaines Wilhems', 'Savanne', 'Rivière Noire', 'Black River',
  'Flacq', 'Moka', 'Pamplemousses', 'Port Louis', 'Rivière du Rempart']
const key = (s:string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/-/g,' ').toLowerCase()
function areaReply(text:string, sent:string) {
  const lang=prompts.get(sent)
  if (!lang) return null
  const answer=text.replace(/^(?:yes|oui|wi)(?:[,.!] *| )/iu,'')
  const area=answer.replace(/[ ?!.]+$/u,'')
  if (!/^[\p{L}][\p{L} '-]{1,60}$/u.test(area)) return null
  const district=districts.find(name=>key(name)===key(area))
  const exact=zoneForLocality(key(area))
  // A direct village answer already has an intake path. A district or a
  // question about an area must not be read as consent or a home address.
  if (!district && !exact) return null
  if (exact && !answer.includes('?') && answer===text) return null
  const name=district || area
  if (exact) return {
    en:'Is '+name+' where you live or where you’d like to work? If it’s for work, which town or village do you live in?',
    fr:'Vous habitez à '+name+' ou vous souhaitez y travailler ? Si c’est pour le travail, dans quelle ville ou quel village habitez-vous ?',
    mfe:'Ou res dan '+name+' ouswa ou anvi travay laba? Si se pou travay, dan ki landrwa ou reste?',
  }[lang]
  return {
    en:'Do you live in '+name+', or are you asking about working there? If you live there, which town or village are you from?',
    fr:'Vous habitez à '+name+' ou vous souhaitez y travailler ? Si vous y habitez, dans quelle ville ou quel village ?',
    mfe:'Ou res dan '+name+' ouswa ou pe demann pou travay laba? Si ou res laba, dan ki landrwa exakteman?',
  }[lang]
}

function asksForAnotherDay(text:string) {
  const question=text.toLowerCase().replace(/[ ?.!]+$/u,'').replace(/ (?:please|pls|svp)$/u,'')
  return /^(?:(?:is there|are there|do you have|can i have|can i come on) )?(?:any other|another|other|a different|any alternative) (?:interview )?(?:dates?|days?)(?: available| for the interview)?$/u.test(question)
    || /^(?:il y a |y a[- ]t[- ]il )?(?:une autre date|un autre jour|d[’']autres dates)(?: pour l[’']entretien)?$/u.test(question)
    || /^(?:ena |zot ena )?(?:enn? )?lot (?:dat|date|zour)(?: pou interview)?$/u.test(question)
}

// Include every unanswered bubble and the original team message in the
// channel recheck. Do not join across staff activity, failures or a long gap.
export function contextualFollowUp(turns: Turn[]) {
  const pending: Turn[] = []
  for (const turn of turns) {
    if (turn.resolved || turn.restricted || turn.reason) return null
    const age=turns[0].received.getTime()-turn.received.getTime()
    if (!Number.isFinite(age) || age>=86_400_000 || (pending.length && turn.received>=pending[0].received)) return null
    if (turn.status) {
      if (!pending.length || turn.status!=='sent' || !turn.outbound_id || !turn.reply) return null
      const text=pending.map(t=>t.body).join(' ').normalize('NFKC').trim().replace(/\s+/gu,' ')
      // The calendar must independently match the full invitation before answering.
      if (asksForAnotherDay(text)) return {pending,previous:turn,alternateDate:true}
      if (turn.acknowledged || pending.some(t=>t.acknowledged)) return null
      const homeDraft=areaReply(text,turn.reply)
      return homeDraft ? {pending,previous:turn,homeDraft} : null
    }
    if (pending.length>=4 || turn.claimed || turn.outbound_id || turn.reply || turn.sent_at || !turn.body.trim()) return null
    pending.unshift(turn)
  }
  return null
}
