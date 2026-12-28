import 'server-only'
import { z } from 'zod'
import { ReviewError, structuredResponse } from './openai-response'
import { discover, suggestions } from './suggestions'

export { MEGA_MODEL } from './model'
export { ReviewError, type ReviewFailure } from './openai-response'

const count=z.number().int().min(0).max(1_000_000)
const inputSchema=z.array(z.object({
  id:z.string().min(1).max(100), area:z.enum(['sales','rider']),
  selected:z.array(z.string().min(1).max(100)).min(1).max(12).optional(),
  occurrences:count, threads:count, regressions:count, scenarios:count,
}).strict()).max(12)
const verdicts=['recommend','review','reject'] as const
const reasons=['consistent','limited_history','conflict','uncertain'] as const
const decision=z.object({id:z.string(),verdict:z.enum(verdicts),reason:z.enum(reasons)}).strict()
const answer=z.object({reviews:z.array(decision).max(12)}).strict()
type Proposal=z.infer<typeof inputSchema>[number]
type Decision=z.infer<typeof decision>

const instructions=[
  'Independently assess each proposed private inbox improvement for an administrator. The examples are fixed test phrases.',
  'Use only the supplied evidence. Occurrences are matches and threads are distinct conversations. Neither establishes a successful outcome.',
  'Recommendations are for further testing. You cannot approve, deploy, message, book, change data or execute actions.',
  'Only the listed exact phrases are proposed. Assess each complete selection as a unit. Do not infer spelling variants or other wording.',
  'Sales may only ask which item a customer means, subject to separate staff evidence across at least three threads and two staff members with no conflicts. Matches here cannot satisfy that gate.',
  'Never infer an item, price, offer, quantity, order, payment or delivery commitment.',
  'Rider changes only allow a one-off clarification about applying for work in a verified private opening. Never assume job intent from a customer delivery, book an interview, promise terms or make hiring decisions.',
  'Protect customer orders and complaints, mixed topics, opt-outs, pricing verification, staff control and explicit interview consent.',
  'Reject conflicting proposals or any regression with reason conflict. Use review and limited_history for weak evidence or missing tests.',
  'Only recommend with reason consistent when multiple threads support a narrow change, at least one scenario was checked and there are no regressions.',
  'If the risks are unclear use review and uncertain. Return one verdict for every supplied ID and no other output.',
].join(' ')

function schema(ids:string[]) {
  return {
    type:'object',required:['reviews'],additionalProperties:false,properties:{
      reviews:{type:'array',items:{type:'object',required:['id','verdict','reason'],additionalProperties:false,
        properties:{id:{type:'string',enum:ids},verdict:{type:'string',enum:verdicts},reason:{type:'string',enum:reasons}}}},
    },
  }
}

function decisions(value:unknown,rows:Proposal[]):Decision[] {
  const parsed=answer.safeParse(value)
  if (!parsed.success) throw new ReviewError('invalid')
  const {reviews}=parsed.data
  const byId=new Map(reviews.map(r=>[r.id,r]))
  if (reviews.length!==rows.length || byId.size!==rows.length) throw new ReviewError('invalid')
  return rows.map(row=>{
    const result=byId.get(row.id)
    if (!result || (result.verdict==='recommend')!==(result.reason==='consistent') ||
        (result.verdict==='recommend' && (row.threads<2 ||
        row.regressions!==0 || !row.scenarios))) throw new ReviewError('invalid')
    return result
  })
}

// The admin endpoint supplies computed counts, never conversation rows.
// Construct the payload from a strict projection and the local catalogue.
export async function assessFixes(input:Proposal[]):Promise<Decision[]> {
  const parsed=inputSchema.safeParse(input)
  if (!parsed.success) throw new ReviewError('invalid')
  const rows=parsed.data
  if (!rows.length) return []
  if (new Set(rows.map(r=>r.id)).size!==rows.length) throw new ReviewError('invalid')
  const proposals=rows.map(r=>{
    const known=suggestions.filter(s=>s.id===r.id && s.area===r.area)
    const matches=known.length?known:discover(r.selected??[]).filter(s=>s.id===r.id && s.area===r.area)
    if (matches.length!==1 || r.threads>r.occurrences) throw new ReviewError('invalid')
    const {id,area,title,phrases}=matches[0]
    // Resolve each selection back to this rule. Never include a caller's
    // wording, a phrase from another proposal or an unselected example.
    const requested=new Set(r.selected ?? phrases)
    const examples=phrases.filter(phrase=>requested.has(phrase))
    if (!examples.length || examples.length!==requested.size || requested.size!==(r.selected??phrases).length)
      throw new ReviewError('invalid')
    return {id,area,title,examples,occurrences:r.occurrences,threads:r.threads,
      regressions:r.regressions,scenarios:r.scenarios}
  })
  const output=await structuredResponse({kind:'proposal_review',instructions,input:JSON.stringify({proposals}),
    schema:schema(rows.map(r=>r.id))})
  return decisions(output,rows)
}
