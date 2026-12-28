import 'server-only'
import { createHash } from 'node:crypto'
import { staffQuestionCandidate } from '@/lib/inbox-ai-agent/staff-question'
import { jobInterestClue } from '@/lib/recruitment/rider-intent'
import { classifyRecruitment } from '@/lib/recruitment/routing'
import { topicCandidate } from '@/lib/recruitment/topic-candidate'
import type { readHistory } from './history'
import { discover, suggestions } from './suggestions'
import { approved, normalizeWording, type Wording, type Area } from './wording'
import { buildPatch } from './patch'

type Sample=Awaited<ReturnType<typeof readHistory>>
const checks=[
  'I want 2','I need two','I want 2 portable fans','Can I buy one wallet?', 'Three for Rs 500?',
  'Do you have my parcel?', 'Cancel my order', 'Do not contact me', 'I do not want to be a courier',
  'Apply now', 'Yes 👍', 'Interested for contractor', 'I want to be a courier and buy a fan',
  'Am interested I have my own car', 'No im asking for the work application',
  'Where is my rider?', 'The driver did not deliver', 'Please change my address', 'Only 1 please',
  'Mo anvi aste enn fan','Je veux annuler ma commande', 'Yes I can attend on Tuesday',
  'I need a rider', 'I have a driving licence', 'Can I get more info on this?', '[Attachment]',
]

// Exactly the same two phrase checks used at runtime. This does not
// reserve a send, infer that a hold is safe or replay any API call.
function result(text:string,rules:Wording) {
  return {sales:staffQuestionCandidate(text,rules),rider:jobInterestClue(text,rules)}
}
function existingJob(text:string) {
  return classifyRecruitment({text,recentJob:false})!=='other'||topicCandidate(text)
}
const digest=(value:string)=>createHash('sha256').update(value).digest('hex')
export function replay(sample:Sample,until:Date,active:readonly {phrase:string}[]=[]) {
  // Exact rules do not overlap. Never offer a paid review for an active phrase.
  const live=new Set(active.map(r=>r.phrase))
  const rows=[...sample.sales,...sample.rider].map(row=>({...row,canonical:normalizeWording(row.text),before:result(row.text,approved)}))
  const found=discover(rows.filter(r=>r.held).map(r=>r.canonical))
  const candidates=[...suggestions,...found].flatMap(({id,area,title,phrases})=>{
    const other:Area=area==='sales'?'rider':'sales'
    // Never re-propose phrases already covered by the current handler.
    const possible=phrases.filter(text=>!live.has(text) && !existingJob(text) && !result(text,approved)[area] && !result(text,approved)[other])
    if (!possible.length) return []
    const evidence=rows.filter(r=>r.held && possible.includes(r.canonical) && (area!=='sales'||r.source==='sales'))
    const independent=new Map<string,Set<string>>()
    for (const row of evidence) {
      const chats=independent.get(row.canonical)??new Set<string>()
      chats.add(row.key)
      independent.set(row.canonical,chats)
    }
    const count=(p:string)=>independent.get(p)?.size??0
    const observed=possible.filter(p=>count(p)>0).sort((a,b)=>count(b)-count(a))
    const repeated=observed.filter(p=>count(p)>=2)
    // Only independently repeated wording can qualify. First sightings and
    // the built-in examples can be inspected, never approved as evidence.
    const selected=(repeated.length?repeated:observed.length?observed:[possible[0]]).slice(0,12)
    const matching=evidence.filter(r=>selected.includes(r.canonical))
    const threads=new Set(matching.map(x=>x.key)).size
    const next:Wording={...approved,[area]:[...approved[area],...selected]}
    let regressions=0, changed=0, oldMatches=0, newMatches=0
    for (const row of rows) {
      const after=result(row.text,next)
      if (row.before[area]) oldMatches++
      if (after[area]) newMatches++
      if (row.before[area]===after[area] && row.before[other]===after[other]) continue
      changed++
      // Already answered turns are controls, never supporting evidence.
      if (!row.held || row.before[other]!==after[other] || row.before[area] || !after[area] ||
          after[other] || !selected.includes(row.canonical) || existingJob(row.text) ||
          (row.source==='rider' && area==='sales')) regressions++
    }
    const negatives=[...checks,...selected.flatMap(p=>['no '+p,p+' cancel my order',p+' and a fan',p+' 55555555',p+'\nstop',p+'? Help'])]
    for (const text of negatives) {
      const before=result(text,approved), after=result(text,next)
      if (before.sales!==after.sales || before.rider!==after.rider) regressions++
    }
    for (const text of selected) {
      const after=result(text,next)
      if (!after[area] || after[other]) regressions++
    }
    const patch=buildPatch(area,selected)
    const proof={id,area,title,phrases:selected,occurrences:matching.length,threads,changed,oldMatches,newMatches,
      regressions,scenarios:negatives.length+selected.length,patch,patchId:digest(patch),
      supported:repeated.length>0 && threads>=2 && changed===matching.length && regressions===0}
    return [proof]
  }).sort((a,b)=>Number(b.supported)-Number(a.supported)||b.threads-a.threads||a.id.localeCompare(b.id))
  const summary={until:until.toISOString(),sales:sample.sales.length,rider:sample.rider.length,
    salesLimited:sample.salesLimited,riderLimited:sample.riderLimited,candidates}
  // No identifiers, transcripts, customer text or raw input in the payload.
  return {...summary,version:digest(JSON.stringify(summary))}
}
export type Replay=ReturnType<typeof replay>
export type Proposal=Replay['candidates'][number]
